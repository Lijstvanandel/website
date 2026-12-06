import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import {
  BarChart3,
  ShieldCheck,
  Video,
  Newspaper,
  Users,
  Clock,
  Eye,
  Download,
  RefreshCw,
  Trash2,
  Search,
  ExternalLink,
  CheckCircle2,
  Play,
  ArrowUpDown,
  Filter,
  Loader2,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface AggregatedVideoAnalytics {
  id: string;
  title: string;
  category: string;
  date: string;
  videoUrl: string;
  memberIds: string[];
  speakers: { id: string; name: string; role: string; type: "Raadslid" | "Burgerraadslid" }[];
  uniqueVisitors: number;
  totalVisits: number;
  avgStaySeconds: number;
  avgWatchSeconds: number;
  totalStaySeconds: number;
  totalWatchSeconds: number;
  durationSeconds: number;
  completionRatePct: number;
  p25Pct: number;
  p50Pct: number;
  p75Pct: number;
  p100Pct: number;
  lastActivityAt: string | null;
}

export interface AggregatedMemberVideoAnalytics {
  memberId: string;
  name: string;
  role: string;
  type: "Raadslid" | "Burgerraadslid";
  photoUrl?: string;
  videoCount: number;
  uniqueVisitors: number;
  totalVisits: number;
  avgStaySeconds: number;
  avgWatchSeconds: number;
  totalWatchSeconds: number;
  completionRatePct: number;
  topVideoTitle: string | null;
  topVideoId: string | null;
  topVideoUniqueVisitors: number;
}

export interface AggregatedArticleAnalytics {
  id: string;
  slug: string;
  title: string;
  category: string;
  authorName: string;
  date: string;
  estimatedReadingMinutes: number;
  uniqueVisitors: number;
  totalVisits: number;
  avgDwellSeconds: number;
  totalDwellSeconds: number;
  completionRatePct: number;
  p25Pct: number;
  p50Pct: number;
  p75Pct: number;
  p100Pct: number;
  lastActivityAt: string | null;
}

export interface ContentAnalyticsReport {
  rangeDays: number | "all";
  generatedAt: string;
  privacyNotice: {
    cookieFree: boolean;
    ipStored: boolean;
    dailyRotatingSalt: boolean;
    respectsDntAndGpc: boolean;
    sessionRetentionHours: number;
  };
  totals: {
    videoUniqueVisitors: number;
    videoTotalVisits: number;
    videoAvgStaySeconds: number;
    videoAvgWatchSeconds: number;
    videoCompletionRatePct: number;
    articleUniqueVisitors: number;
    articleTotalVisits: number;
    articleAvgDwellSeconds: number;
    articleCompletionRatePct: number;
    trackedVideosCount: number;
    trackedArticlesCount: number;
  };
  dailyTrend: {
    date: string;
    videoUniqueVisitors: number;
    videoVisits: number;
    articleUniqueVisitors: number;
    articleVisits: number;
  }[];
  members: AggregatedMemberVideoAnalytics[];
  videos: AggregatedVideoAnalytics[];
  articles: AggregatedArticleAnalytics[];
}

type RangeOption = "7" | "30" | "90" | "all";
type SubTab = "members" | "videos" | "articles";

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  if (s === 0) return "0s";
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  if (mins < 60) {
    return rem > 0 ? `${mins}m ${String(rem).padStart(2, "0")}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}u ${String(remMins).padStart(2, "0")}m`;
}

function formatShortDate(dateStr?: string | null): string {
  if (!dateStr) return "—";
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleDateString("nl-NL", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function RetentionStrip({
  p25,
  p50,
  p75,
  p100,
  label,
}: {
  p25: number;
  p50: number;
  p75: number;
  p100: number;
  label: string;
}) {
  return (
    <div className="space-y-1 min-w-[140px]">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-semibold text-foreground">{Math.round(p100)}%</span>
      </div>
      <div className="grid grid-cols-4 gap-1" title={`25%: ${p25}% • 50%: ${p50}% • 75%: ${p75}% • 100%: ${p100}%`}>
        {[
          { pct: p25, tag: "25%" },
          { pct: p50, tag: "50%" },
          { pct: p75, tag: "75%" },
          { pct: p100, tag: "100%" },
        ].map((step) => (
          <div key={step.tag} className="space-y-0.5">
            <div className="h-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-all"
                style={{ width: `${Math.min(100, Math.max(0, Math.round(step.pct)))}%` }}
              />
            </div>
            <div className="text-[9px] text-center text-muted-foreground tabular-nums">
              {Math.round(step.pct)}%
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

interface ContentAnalyticsManagerProps {
  token?: string | null;
}

export const ContentAnalyticsManager: React.FC<ContentAnalyticsManagerProps> = ({ token }) => {
  const { token: authToken } = useAuth();
  const effectiveToken = token || authToken || "";

  const [range, setRange] = useState<RangeOption>("30");
  const [subTab, setSubTab] = useState<SubTab>("members");
  const [report, setReport] = useState<ContentAnalyticsReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);
  const [resetDialogOpen, setResetDialogOpen] = useState<boolean>(false);
  const [resetting, setResetting] = useState<boolean>(false);

  // Filters & sorting
  const [memberRoleFilter, setMemberRoleFilter] = useState<"all" | "Raadslid" | "Burgerraadslid">("all");
  const [memberSort, setMemberSort] = useState<"unique" | "stay" | "completion" | "videos">("unique");

  const [videoSearch, setVideoSearch] = useState<string>("");
  const [videoRoleFilter, setVideoRoleFilter] = useState<"all" | "Raadslid" | "Burgerraadslid">("all");
  const [videoMemberFilter, setVideoMemberFilter] = useState<string>("all");
  const [videoOnlyViewed, setVideoOnlyViewed] = useState<boolean>(false);
  const [videoSort, setVideoSort] = useState<"unique" | "stay" | "watch" | "completion" | "newest">("unique");

  const [articleSearch, setArticleSearch] = useState<string>("");
  const [articleOnlyViewed, setArticleOnlyViewed] = useState<boolean>(false);
  const [articleSort, setArticleSort] = useState<"unique" | "dwell" | "completion" | "newest">("unique");

  const fetchReport = useCallback(
    async (selectedRange: RangeOption = range) => {
      if (!effectiveToken) return;
      setLoading(true);
      try {
        const res = await fetch(`/api/admin/analytics/content?days=${encodeURIComponent(selectedRange)}`, {
          headers: {
            Authorization: `Bearer ${effectiveToken}`,
          },
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as ContentAnalyticsReport;
        setReport(data);
      } catch (err) {
        console.error("Fout bij laden bereiksstatistieken:", err);
        toast.error("Kon de bereiks- en kijkcijfers niet laden.");
      } finally {
        setLoading(false);
      }
    },
    [effectiveToken, range]
  );

  useEffect(() => {
    fetchReport(range);
  }, [fetchReport, range]);

  const handleExportCsv = async () => {
    if (!effectiveToken) return;
    setExporting(true);
    try {
      const res = await fetch(`/api/admin/analytics/content/export?days=${encodeURIComponent(range)}`, {
        headers: {
          Authorization: `Bearer ${effectiveToken}`,
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `bereik-kijkcijfers-${range === "all" ? "alle" : `${range}d`}-${new Date()
        .toISOString()
        .slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success("CSV-rapport gedownload.");
    } catch (err) {
      console.error("Fout bij CSV-export:", err);
      toast.error("Exporteren naar CSV is mislukt.");
    } finally {
      setExporting(false);
    }
  };

  const handleResetAnalytics = async () => {
    if (!effectiveToken) return;
    setResetting(true);
    try {
      const res = await fetch("/api/admin/analytics/content", {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${effectiveToken}`,
        },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      toast.success("Alle anonieme bereiksstatistieken zijn gewist.");
      setResetDialogOpen(false);
      fetchReport(range);
    } catch (err) {
      console.error("Fout bij wissen statistieken:", err);
      toast.error("Wissen van de statistieken is mislukt.");
    } finally {
      setResetting(false);
    }
  };

  const handleInspectMemberVideos = (memberId: string) => {
    setVideoMemberFilter(memberId);
    setVideoRoleFilter("all");
    setVideoSearch("");
    setVideoOnlyViewed(false);
    setSubTab("videos");
  };

  // Role breakdown (Raadsleden vs Burgerraadsleden)
  const roleSummary = useMemo(() => {
    const members = report?.members || [];
    const aggregate = (type: "Raadslid" | "Burgerraadslid") => {
      const subset = members.filter((m) => m.type === type);
      const uniqueVisitors = subset.reduce((sum, m) => sum + m.uniqueVisitors, 0);
      const totalVisits = subset.reduce((sum, m) => sum + m.totalVisits, 0);
      const videoCount = subset.reduce((sum, m) => sum + m.videoCount, 0);
      const weightedStay = subset.reduce((sum, m) => sum + m.avgStaySeconds * m.totalVisits, 0);
      return {
        memberCount: subset.length,
        videoCount,
        uniqueVisitors,
        totalVisits,
        avgStaySeconds: totalVisits > 0 ? Math.round(weightedStay / totalVisits) : 0,
      };
    };
    return {
      raadslid: aggregate("Raadslid"),
      burgerraadslid: aggregate("Burgerraadslid"),
    };
  }, [report?.members]);

  const filteredMembers = useMemo(() => {
    const list = (report?.members || []).filter((m) =>
      memberRoleFilter === "all" ? true : m.type === memberRoleFilter
    );
    return [...list].sort((a, b) => {
      if (memberSort === "stay") return b.avgStaySeconds - a.avgStaySeconds || b.uniqueVisitors - a.uniqueVisitors;
      if (memberSort === "completion") return b.completionRatePct - a.completionRatePct || b.uniqueVisitors - a.uniqueVisitors;
      if (memberSort === "videos") return b.videoCount - a.videoCount || b.uniqueVisitors - a.uniqueVisitors;
      return b.uniqueVisitors - a.uniqueVisitors || b.totalVisits - a.totalVisits || b.videoCount - a.videoCount;
    });
  }, [report?.members, memberRoleFilter, memberSort]);

  const filteredVideos = useMemo(() => {
    const q = videoSearch.trim().toLowerCase();
    const list = (report?.videos || []).filter((v) => {
      if (videoOnlyViewed && v.uniqueVisitors === 0) return false;
      if (videoMemberFilter !== "all" && !v.memberIds.includes(videoMemberFilter)) return false;
      if (videoRoleFilter !== "all") {
        const hasRole = v.speakers.some((s) => s.type === videoRoleFilter);
        if (!hasRole) return false;
      }
      if (q) {
        const hay = `${v.title} ${v.category} ${v.speakers.map((s) => s.name).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (videoSort === "stay") return b.avgStaySeconds - a.avgStaySeconds || b.uniqueVisitors - a.uniqueVisitors;
      if (videoSort === "watch") return b.avgWatchSeconds - a.avgWatchSeconds || b.uniqueVisitors - a.uniqueVisitors;
      if (videoSort === "completion") return b.completionRatePct - a.completionRatePct || b.uniqueVisitors - a.uniqueVisitors;
      if (videoSort === "newest") return String(b.date || "").localeCompare(String(a.date || ""));
      return b.uniqueVisitors - a.uniqueVisitors || b.totalVisits - a.totalVisits;
    });
  }, [report?.videos, videoSearch, videoRoleFilter, videoMemberFilter, videoOnlyViewed, videoSort]);

  const filteredArticles = useMemo(() => {
    const q = articleSearch.trim().toLowerCase();
    const list = (report?.articles || []).filter((a) => {
      if (articleOnlyViewed && a.uniqueVisitors === 0) return false;
      if (q) {
        const hay = `${a.title} ${a.authorName} ${a.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (articleSort === "dwell") return b.avgDwellSeconds - a.avgDwellSeconds || b.uniqueVisitors - a.uniqueVisitors;
      if (articleSort === "completion") return b.completionRatePct - a.completionRatePct || b.uniqueVisitors - a.uniqueVisitors;
      if (articleSort === "newest") return String(b.date || "").localeCompare(String(a.date || ""));
      return b.uniqueVisitors - a.uniqueVisitors || b.totalVisits - a.totalVisits;
    });
  }, [report?.articles, articleSearch, articleOnlyViewed, articleSort]);

  const maxDailyTotal = useMemo(() => {
    const trend = report?.dailyTrend || [];
    return Math.max(
      1,
      ...trend.map((d) => (d.videoUniqueVisitors || 0) + (d.articleUniqueVisitors || 0))
    );
  }, [report?.dailyTrend]);

  const totals = report?.totals;

  return (
    <div className="space-y-6">
      {/* Header & Actiebalk */}
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-1.5">
              <ShieldCheck className="w-4 h-4" />
              <span>AVG-proof &amp; Cookieloos Bereik</span>
            </div>
            <h2 className="text-2xl font-display text-foreground">
              Bereik &amp; Kijkcijfers van Video&apos;s en Artikelen
            </h2>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              Inzicht in hoeveel unieke bezoekers elke video van (burger)raadsleden en elk nieuwsartikel bekijken, en hoelang zij gemiddeld blijven hangen — volledig zonder cookies of persoonsgegevens.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Periode-filter */}
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-1">
              {(
                [
                  { id: "7", label: "7 dagen" },
                  { id: "30", label: "30 dagen" },
                  { id: "90", label: "90 dagen" },
                  { id: "all", label: "Alles" },
                ] as { id: RangeOption; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRange(opt.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    range === opt.id
                      ? "bg-accent text-accent-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => fetchReport(range)}
              disabled={loading}
              className="gap-1.5 text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Verversen</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleExportCsv}
              disabled={exporting || loading}
              className="gap-1.5 text-xs cursor-pointer border-accent/40 text-accent hover:bg-accent/10"
            >
              {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>Exporteer CSV</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setResetDialogOpen(true)}
              className="gap-1.5 text-xs cursor-pointer text-destructive border-destructive/30 hover:bg-destructive/10"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Reset</span>
            </Button>
          </div>
        </div>

        {/* AVG / Privacy-waarborg balk */}
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-xs text-emerald-900 dark:text-emerald-200">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <span className="font-semibold flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              AVG &amp; Telecommunicatiewet (art. 11.7a) geborgd:
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Geen cookies of localStorage
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Geen IP-opslag (dagelijks roterende RAM-hash)
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Automatische opschoning na 24 uur (alleen dagtotalen)
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              Respecteert Do-Not-Track &amp; GPC
            </span>
          </div>
        </div>

        {/* 4 KPI Samenvattingskaarten */}
        {loading && !report ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-28 rounded-xl bg-muted/50 animate-pulse border border-border/50" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-border bg-background/60 p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="font-medium">Unieke video-bezoekers</span>
                <Video className="w-4 h-4 text-accent" />
              </div>
              <div className="text-3xl font-display font-bold text-foreground tabular-nums">
                {(totals?.videoUniqueVisitors || 0).toLocaleString("nl-NL")}
              </div>
              <div className="text-xs text-muted-foreground flex items-center justify-between">
                <span>{(totals?.videoTotalVisits || 0).toLocaleString("nl-NL")} weergaven</span>
                <span>{totals?.trackedVideosCount || 0} video&apos;s</span>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="font-medium">Gem. verblijftijd video&apos;s</span>
                <Clock className="w-4 h-4 text-blue-500" />
              </div>
              <div className="text-3xl font-display font-bold text-foreground tabular-nums">
                {formatDuration(totals?.videoAvgStaySeconds || 0)}
              </div>
              <div className="text-xs text-muted-foreground flex items-center justify-between">
                <span>Kijktijd: {formatDuration(totals?.videoAvgWatchSeconds || 0)}</span>
                <span>Uitgekeken: {Math.round(totals?.videoCompletionRatePct || 0)}%</span>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="font-medium">Unieke artikel-lezers</span>
                <Newspaper className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              </div>
              <div className="text-3xl font-display font-bold text-foreground tabular-nums">
                {(totals?.articleUniqueVisitors || 0).toLocaleString("nl-NL")}
              </div>
              <div className="text-xs text-muted-foreground flex items-center justify-between">
                <span>{(totals?.articleTotalVisits || 0).toLocaleString("nl-NL")} bezoeken</span>
                <span>{totals?.trackedArticlesCount || 0} artikelen</span>
              </div>
            </div>

            <div className="rounded-xl border border-border bg-background/60 p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="font-medium">Gem. leestijd artikelen</span>
                <Eye className="w-4 h-4 text-amber-500" />
              </div>
              <div className="text-3xl font-display font-bold text-foreground tabular-nums">
                {formatDuration(totals?.articleAvgDwellSeconds || 0)}
              </div>
              <div className="text-xs text-muted-foreground flex items-center justify-between">
                <span>Actief op scherm</span>
                <span>Uitgelezen: {Math.round(totals?.articleCompletionRatePct || 0)}%</span>
              </div>
            </div>
          </div>
        )}

        {/* Dagelijks trend-overzicht (indien data aanwezig) */}
        {report && report.dailyTrend.length > 0 && (
          <div className="rounded-xl border border-border/70 bg-muted/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-foreground flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-accent" />
                <span>Dagelijkse unieke bezoekers (laatste {Math.min(report.dailyTrend.length, 30)} actieve dagen)</span>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-accent inline-block" />
                  Video&apos;s
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
                  Artikelen
                </span>
              </div>
            </div>
            <div className="flex items-end gap-1.5 h-24 pt-2 overflow-x-auto">
              {report.dailyTrend.slice(-30).map((day) => {
                const totalDay = day.videoUniqueVisitors + day.articleUniqueVisitors;
                const videoH = Math.max(
                  day.videoUniqueVisitors > 0 ? 6 : 0,
                  Math.round((day.videoUniqueVisitors / maxDailyTotal) * 80)
                );
                const articleH = Math.max(
                  day.articleUniqueVisitors > 0 ? 6 : 0,
                  Math.round((day.articleUniqueVisitors / maxDailyTotal) * 80)
                );
                return (
                  <div
                    key={day.date}
                    className="flex-1 min-w-[16px] flex flex-col items-center justify-end gap-1 group"
                    title={`${day.date}: ${day.videoUniqueVisitors} unieke video-bezoekers, ${day.articleUniqueVisitors} unieke artikel-lezers`}
                  >
                    <div className="w-full max-w-[26px] flex flex-col justify-end rounded-t overflow-hidden">
                      {articleH > 0 && (
                        <div className="w-full bg-emerald-500/85" style={{ height: `${articleH}px` }} />
                      )}
                      {videoH > 0 && (
                        <div className="w-full bg-accent" style={{ height: `${videoH}px` }} />
                      )}
                      {totalDay === 0 && <div className="w-full h-1 bg-muted rounded" />}
                    </div>
                    <span className="text-[9px] text-muted-foreground tabular-nums">
                      {day.date.slice(5)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Sub-navigatie: Per (Burger)raadslid / Alle Video's / Nieuwsartikelen */}
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <div className="inline-flex flex-wrap rounded-lg border border-border bg-muted/40 p-1 gap-1">
            <button
              type="button"
              onClick={() => setSubTab("members")}
              className={`px-3.5 py-2 rounded-md text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                subTab === "members"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Users className="w-4 h-4" />
              <span>Per (Burger)raadslid ({report?.members.length || 0})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("videos")}
              className={`px-3.5 py-2 rounded-md text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                subTab === "videos"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Video className="w-4 h-4" />
              <span>Alle Video&apos;s ({report?.videos.length || 0})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubTab("articles")}
              className={`px-3.5 py-2 rounded-md text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                subTab === "articles"
                  ? "bg-accent text-accent-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <Newspaper className="w-4 h-4" />
              <span>Nieuwsartikelen ({report?.articles.length || 0})</span>
            </button>
          </div>

          {report?.generatedAt && (
            <span className="text-[11px] text-muted-foreground">
              Laatst bijgewerkt: {new Date(report.generatedAt).toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </div>

        {/* TAB 1: PER (BURGER)RAADSLID */}
        {subTab === "members" && (
          <div className="space-y-5">
            {/* Vergelijking Raadsleden vs Burgerraadsleden */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-border bg-background/60 p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-400 mb-1">
                    <span>Raadsleden</span>
                    <span className="text-muted-foreground font-normal">
                      ({roleSummary.raadslid.memberCount} leden • {roleSummary.raadslid.videoCount} video&apos;s)
                    </span>
                  </div>
                  <div className="text-2xl font-display font-bold text-foreground tabular-nums">
                    {roleSummary.raadslid.uniqueVisitors.toLocaleString("nl-NL")} unieke bezoekers
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {roleSummary.raadslid.totalVisits.toLocaleString("nl-NL")} weergaven • gem. verblijftijd{" "}
                    <strong className="text-foreground">{formatDuration(roleSummary.raadslid.avgStaySeconds)}</strong>
                  </div>
                </div>
                <Button
                  type="button"
                  variant={memberRoleFilter === "Raadslid" ? "default" : "outline"}
                  size="sm"
                  className="text-xs shrink-0 cursor-pointer"
                  onClick={() =>
                    setMemberRoleFilter((prev) => (prev === "Raadslid" ? "all" : "Raadslid"))
                  }
                >
                  {memberRoleFilter === "Raadslid" ? "Toon allen" : "Filter"}
                </Button>
              </div>

              <div className="rounded-xl border border-border bg-background/60 p-4 flex items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 mb-1">
                    <span>Burgerraadsleden</span>
                    <span className="text-muted-foreground font-normal">
                      ({roleSummary.burgerraadslid.memberCount} leden • {roleSummary.burgerraadslid.videoCount} video&apos;s)
                    </span>
                  </div>
                  <div className="text-2xl font-display font-bold text-foreground tabular-nums">
                    {roleSummary.burgerraadslid.uniqueVisitors.toLocaleString("nl-NL")} unieke bezoekers
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {roleSummary.burgerraadslid.totalVisits.toLocaleString("nl-NL")} weergaven • gem. verblijftijd{" "}
                    <strong className="text-foreground">
                      {formatDuration(roleSummary.burgerraadslid.avgStaySeconds)}
                    </strong>
                  </div>
                </div>
                <Button
                  type="button"
                  variant={memberRoleFilter === "Burgerraadslid" ? "default" : "outline"}
                  size="sm"
                  className="text-xs shrink-0 cursor-pointer"
                  onClick={() =>
                    setMemberRoleFilter((prev) => (prev === "Burgerraadslid" ? "all" : "Burgerraadslid"))
                  }
                >
                  {memberRoleFilter === "Burgerraadslid" ? "Toon allen" : "Filter"}
                </Button>
              </div>
            </div>

            {/* Filter- en sorteerbalk */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <Filter className="w-4 h-4 text-muted-foreground" />
                {(["all", "Raadslid", "Burgerraadslid"] as const).map((role) => (
                  <button
                    key={role}
                    type="button"
                    onClick={() => setMemberRoleFilter(role)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      memberRoleFilter === role
                        ? "bg-accent/15 border-accent text-accent font-semibold"
                        : "bg-background border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {role === "all" ? "Alle fractieleden" : role}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 text-xs">
                <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
                <select
                  value={memberSort}
                  onChange={(e) => setMemberSort(e.target.value as typeof memberSort)}
                  className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
                >
                  <option value="unique">Sorteer: Meeste unieke bezoekers</option>
                  <option value="stay">Sorteer: Langste verblijftijd</option>
                  <option value="completion">Sorteer: Hoogste uitkijk %</option>
                  <option value="videos">Sorteer: Meeste video&apos;s</option>
                </select>
              </div>
            </div>

            {/* Tabel per (burger)raadslid */}
            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left py-3 px-4 font-semibold">(Burger)raadslid</th>
                    <th className="text-right py-3 px-3 font-semibold">Video&apos;s</th>
                    <th className="text-right py-3 px-3 font-semibold">Unieke bezoekers</th>
                    <th className="text-right py-3 px-3 font-semibold">Weergaven</th>
                    <th className="text-right py-3 px-3 font-semibold">Gem. verblijftijd</th>
                    <th className="text-right py-3 px-3 font-semibold">Uitgekeken</th>
                    <th className="text-left py-3 px-4 font-semibold">Meest bekeken video</th>
                    <th className="text-right py-3 px-4 font-semibold">Actie</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredMembers.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-sm text-muted-foreground">
                        Geen fractieleden gevonden voor dit filter.
                      </td>
                    </tr>
                  ) : (
                    filteredMembers.map((m) => (
                      <tr key={m.memberId} className="hover:bg-muted/30 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3">
                            {m.photoUrl ? (
                              <img
                                src={m.photoUrl}
                                alt={m.name}
                                className="w-9 h-9 rounded-full object-cover border border-border shrink-0"
                              />
                            ) : (
                              <div className="w-9 h-9 rounded-full bg-accent/15 text-accent font-bold text-xs flex items-center justify-center shrink-0">
                                {m.name
                                  .split(" ")
                                  .map((p) => p[0])
                                  .slice(0, 2)
                                  .join("")}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{m.name}</div>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                    m.type === "Burgerraadslid"
                                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                      : "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                                  }`}
                                >
                                  {m.type}
                                </span>
                                {m.role && m.role.toLowerCase() !== m.type.toLowerCase() && (
                                  <span className="text-[11px] text-muted-foreground truncate max-w-[160px]">
                                    {m.role}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums text-muted-foreground">
                          {m.videoCount}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums font-bold text-foreground">
                          {m.uniqueVisitors.toLocaleString("nl-NL")}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums text-muted-foreground">
                          {m.totalVisits.toLocaleString("nl-NL")}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums">
                          <div className="font-semibold text-foreground">{formatDuration(m.avgStaySeconds)}</div>
                          {m.avgWatchSeconds > 0 && m.avgWatchSeconds !== m.avgStaySeconds && (
                            <div className="text-[11px] text-muted-foreground">
                              kijk: {formatDuration(m.avgWatchSeconds)}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right tabular-nums">
                          <span className="font-semibold text-foreground">
                            {Math.round(m.completionRatePct)}%
                          </span>
                        </td>
                        <td className="py-3 px-4 max-w-[260px]">
                          {m.topVideoTitle ? (
                            <div className="space-y-0.5">
                              {m.topVideoId && !m.topVideoId.startsWith("vid-") && !m.topVideoId.startsWith("news-video-") ? (
                                <Link
                                  to={`/video/${m.topVideoId}`}
                                  className="text-xs font-medium text-foreground hover:text-accent line-clamp-1 inline-flex items-center gap-1"
                                >
                                  <span className="truncate">{m.topVideoTitle}</span>
                                  <ExternalLink className="w-3 h-3 shrink-0" />
                                </Link>
                              ) : (
                                <div className="text-xs font-medium text-foreground truncate">
                                  {m.topVideoTitle}
                                </div>
                              )}
                              <div className="text-[11px] text-muted-foreground">
                                {m.topVideoUniqueVisitors} unieke bezoekers
                              </div>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground italic">Nog geen metingen</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleInspectMemberVideos(m.memberId)}
                            className="text-xs h-8 cursor-pointer"
                          >
                            Bekijk video&apos;s
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: ALLE VIDEO'S */}
        {subTab === "videos" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={videoSearch}
                  onChange={(e) => setVideoSearch(e.target.value)}
                  placeholder="Zoek op videotitel, onderwerp of spreker..."
                  className="pl-9 h-9 text-xs"
                />
              </div>

              <select
                value={videoRoleFilter}
                onChange={(e) => setVideoRoleFilter(e.target.value as typeof videoRoleFilter)}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
              >
                <option value="all">Alle rollen</option>
                <option value="Raadslid">Raadsleden</option>
                <option value="Burgerraadslid">Burgerraadsleden</option>
              </select>

              <select
                value={videoMemberFilter}
                onChange={(e) => setVideoMemberFilter(e.target.value)}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-foreground max-w-[200px]"
              >
                <option value="all">Alle sprekers</option>
                {(report?.members || []).map((m) => (
                  <option key={m.memberId} value={m.memberId}>
                    {m.name} ({m.type})
                  </option>
                ))}
              </select>

              <select
                value={videoSort}
                onChange={(e) => setVideoSort(e.target.value as typeof videoSort)}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
              >
                <option value="unique">Sorteer: Unieke bezoekers</option>
                <option value="stay">Sorteer: Langste verblijftijd</option>
                <option value="watch">Sorteer: Langste kijktijd</option>
                <option value="completion">Sorteer: Hoogste uitkijk %</option>
                <option value="newest">Sorteer: Nieuwste video</option>
              </select>

              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={videoOnlyViewed}
                  onChange={(e) => setVideoOnlyViewed(e.target.checked)}
                  className="rounded border-border"
                />
                <span>Alleen bekeken</span>
              </label>

              {videoMemberFilter !== "all" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setVideoMemberFilter("all")}
                  className="text-xs h-8 cursor-pointer"
                >
                  Filter wissen
                </Button>
              )}
            </div>

            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left py-3 px-4 font-semibold">Video</th>
                    <th className="text-left py-3 px-3 font-semibold">Spreker(s)</th>
                    <th className="text-right py-3 px-3 font-semibold">Unieke bezoekers</th>
                    <th className="text-right py-3 px-3 font-semibold">Weergaven</th>
                    <th className="text-right py-3 px-3 font-semibold">Gem. verblijftijd</th>
                    <th className="text-right py-3 px-3 font-semibold">Gem. kijktijd</th>
                    <th className="text-left py-3 px-4 font-semibold">Uitkijk-retentie (25/50/75/100%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredVideos.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                        Geen video&apos;s gevonden die voldoen aan uw filters.
                      </td>
                    </tr>
                  ) : (
                    filteredVideos.map((v) => {
                      const isDirectVideoRoute = !v.id.startsWith("vid-") && !v.id.startsWith("news-video-");
                      return (
                        <tr key={v.id} className="hover:bg-muted/30 transition-colors">
                          <td className="py-3 px-4 max-w-[320px]">
                            <div className="space-y-1">
                              {isDirectVideoRoute ? (
                                <Link
                                  to={`/video/${v.id}`}
                                  className="font-semibold text-foreground hover:text-accent inline-flex items-start gap-1.5 leading-snug"
                                >
                                  <Play className="w-3.5 h-3.5 text-accent shrink-0 mt-0.5" />
                                  <span className="line-clamp-2">{v.title}</span>
                                </Link>
                              ) : (
                                <div className="font-semibold text-foreground flex items-start gap-1.5 leading-snug">
                                  <Play className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                                  <span className="line-clamp-2">{v.title}</span>
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                                {v.category && <span>{v.category}</span>}
                                {v.date && <span>• {formatShortDate(v.date)}</span>}
                                {v.durationSeconds > 0 && <span>• Duur: {formatDuration(v.durationSeconds)}</span>}
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            {v.speakers.length > 0 ? (
                              <div className="flex flex-col gap-1">
                                {v.speakers.map((s) => (
                                  <div key={s.id} className="flex items-center gap-1.5">
                                    <span className="text-xs font-medium text-foreground">{s.name}</span>
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${
                                        s.type === "Burgerraadslid"
                                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                          : "bg-blue-500/15 text-blue-700 dark:text-blue-300"
                                      }`}
                                    >
                                      {s.type}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">Algemeen / Redactie</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums font-bold text-foreground">
                            {v.uniqueVisitors.toLocaleString("nl-NL")}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums text-muted-foreground">
                            {v.totalVisits.toLocaleString("nl-NL")}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums font-semibold text-foreground">
                            {formatDuration(v.avgStaySeconds)}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums text-muted-foreground">
                            {formatDuration(v.avgWatchSeconds)}
                          </td>
                          <td className="py-3 px-4">
                            <RetentionStrip
                              p25={v.p25Pct}
                              p50={v.p50Pct}
                              p75={v.p75Pct}
                              p100={v.p100Pct}
                              label="Uitgekeken"
                            />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: NIEUWSARTIKELEN */}
        {subTab === "articles" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={articleSearch}
                  onChange={(e) => setArticleSearch(e.target.value)}
                  placeholder="Zoek op artikeltitel, auteur of categorie..."
                  className="pl-9 h-9 text-xs"
                />
              </div>

              <select
                value={articleSort}
                onChange={(e) => setArticleSort(e.target.value as typeof articleSort)}
                className="h-9 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
              >
                <option value="unique">Sorteer: Unieke lezers</option>
                <option value="dwell">Sorteer: Langste verblijftijd</option>
                <option value="completion">Sorteer: Meest uitgelezen %</option>
                <option value="newest">Sorteer: Nieuwste artikel</option>
              </select>

              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={articleOnlyViewed}
                  onChange={(e) => setArticleOnlyViewed(e.target.checked)}
                  className="rounded border-border"
                />
                <span>Alleen gelezen</span>
              </label>
            </div>

            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 border-b border-border text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left py-3 px-4 font-semibold">Nieuwsartikel</th>
                    <th className="text-left py-3 px-3 font-semibold">Auteur &amp; Categorie</th>
                    <th className="text-right py-3 px-3 font-semibold">Unieke bezoekers</th>
                    <th className="text-right py-3 px-3 font-semibold">Bezoeken</th>
                    <th className="text-right py-3 px-3 font-semibold">Gem. verblijftijd</th>
                    <th className="text-left py-3 px-4 font-semibold">Leesdiepte (25/50/75/100%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {filteredArticles.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-sm text-muted-foreground">
                        Geen nieuwsartikelen gevonden voor deze selectie.
                      </td>
                    </tr>
                  ) : (
                    filteredArticles.map((a) => {
                      const expectedSec = (a.estimatedReadingMinutes || 1) * 60;
                      const readRatio =
                        a.avgDwellSeconds > 0 ? Math.min(200, Math.round((a.avgDwellSeconds / expectedSec) * 100)) : 0;
                      return (
                        <tr key={a.id} className="hover:bg-muted/30 transition-colors">
                          <td className="py-3 px-4 max-w-[340px]">
                            <div className="space-y-1">
                              <Link
                                to={`/nieuws/${a.slug || a.id}`}
                                className="font-semibold text-foreground hover:text-accent inline-flex items-start gap-1.5 leading-snug"
                              >
                                <span className="line-clamp-2">{a.title}</span>
                                <ExternalLink className="w-3 h-3 shrink-0 mt-1 text-muted-foreground" />
                              </Link>
                              <div className="text-[11px] text-muted-foreground">
                                {formatShortDate(a.date)} • Geschatte leestijd: {a.estimatedReadingMinutes} min
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-xs font-medium text-foreground">{a.authorName}</div>
                            <div className="text-[11px] text-muted-foreground">{a.category}</div>
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums font-bold text-foreground">
                            {a.uniqueVisitors.toLocaleString("nl-NL")}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums text-muted-foreground">
                            {a.totalVisits.toLocaleString("nl-NL")}
                          </td>
                          <td className="py-3 px-3 text-right tabular-nums">
                            <div className="font-semibold text-foreground">{formatDuration(a.avgDwellSeconds)}</div>
                            {readRatio > 0 && (
                              <div className="text-[11px] text-muted-foreground flex items-center justify-end gap-1">
                                <Sparkles className="w-3 h-3 text-accent" />
                                <span>{readRatio}% v. leestijd</span>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <RetentionStrip
                              p25={a.p25Pct}
                              p50={a.p50Pct}
                              p75={a.p75Pct}
                              p100={a.p100Pct}
                              label="Uitgelezen"
                            />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Bevestigingsdialoog voor wissen */}
      <Dialog open={resetDialogOpen} onOpenChange={setResetDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Anonieme bereiksstatistieken wissen?</DialogTitle>
            <DialogDescription>
              Hiermee worden alle opgeslagen dagtotalen voor video&apos;s en nieuwsartikelen definitief gewist. Dit kan niet ongedaan worden gemaakt.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setResetDialogOpen(false)}
              disabled={resetting}
              className="cursor-pointer"
            >
              Annuleren
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={handleResetAnalytics}
              disabled={resetting}
              className="gap-2 cursor-pointer"
            >
              {resetting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              <span>Definitief wissen</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ContentAnalyticsManager;
