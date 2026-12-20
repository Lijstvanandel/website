import { useParams, Link, useNavigate } from "react-router-dom";
import { useState, useEffect, useMemo } from "react";
import {
  Mail,
  Instagram,
  Facebook,
  Linkedin,
  Twitter,
  Send,
  Video,
  Phone,
  ArrowLeft,
  ArrowRight,
  FileText,
  Newspaper,
  BarChart3,
  User,
  Users,
  MapPin,
  RefreshCw,
  HeartHandshake,
  CheckCircle2,
  Calendar as CalIcon,
  FolderTree,
  Layers,
  Search,
  Filter,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ChevronUp,
  ArrowUpDown,
  SlidersHorizontal,
  X,
  ExternalLink,
  Landmark,
  Building2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
} from "@/components/ui/carousel";
import { BelafspraakDialog } from "@/components/BelafspraakDialog";
import { VideoPlayer } from "@/components/VideoPlayer";
import { NewsItem } from "@/data/news";
import { WijkItem } from "@/types/wijk";
import { Dossier } from "@/types/dossier";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import { getSubdossierClientThumbnail } from "@/lib/dossierClientUtils";
import { BUURTKAART_WIJKEN, LEGACY_SLUG_MAP } from "@/data/defaultWijken";
import { HOOGEVEEN_WIJKEN_PRESET, HOOGEVEEN_LEGACY_SLUG_MAP } from "@/data/hoogeveenMapData";
import { FormattedMathText } from "@/utils/mathRenderer";
import { getVideoThumbnail } from "@/lib/videoUtils";
import { buildCanonicalUrl, stripHtmlForMeta, updateClientSeoHead } from "@/lib/seoHead";
import { getResponsiveImageAttrs } from "@/lib/imageOptimizer";

function formatSocialUrl(platform: string, value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  if (platform === "instagram") return `https://instagram.com/${trimmed.replace(/^@/, "")}`;
  if (platform === "facebook") return `https://facebook.com/${trimmed}`;
  if (platform === "twitter") return `https://x.com/${trimmed.replace(/^@/, "")}`;
  if (platform === "telegram") return `https://t.me/${trimmed.replace(/^@/, "")}`;
  if (platform === "tiktok") return `https://tiktok.com/@${trimmed.replace(/^@/, "")}`;
  if (platform === "linkedin") return `https://linkedin.com/in/${trimmed}`;
  return `https://${trimmed}`;
}

const DEFAULT_DOSSIERS = [
  {
    titel: "Verkeersveiligheid en wijkontsluiting",
    status: "Lopend",
    samenvatting: "Aandacht voor veilige fietspaden, oversteekplaatsen en remmende maatregelen rondom scholen en kruispunten.",
  },
  {
    titel: "Behoud voorzieningen en leefbaarheid",
    status: "In voorbereiding",
    samenvatting: "Onderzoek naar behoeften aan buurtactiviteiten, ontmoetingsruimten en behoud van lokale basisvoorzieningen.",
  },
  {
    titel: "Duurzaamheid en energiekosten",
    status: "Verkennend",
    samenvatting: "Betaalbare verduurzaming zonder onevenredig hoge lasten voor bewoners en ondernemers in de buurt.",
  },
];

const DEFAULT_CIJFERS = [
  { label: "Woningmarkt", waarde: "Lokale voorrang", gemeente: "Speerpunt", nederland: "OSL" },
  { label: "Groenvoorziening", waarde: "Kwaliteit & rust", gemeente: "Behoud", nederland: "Natuur" },
  { label: "Bereikbaarheid", waarde: "Fiets & OV", gemeente: "Prioriteit", nederland: "Veilig" },
  { label: "Inspraak", waarde: "Direct contact", gemeente: "Wijkgericht", nederland: "Inwoner eerst" },
];

interface WijkVideo {
  id: string;
  title: string;
  burgerraadslidTitle?: string;
  description?: string;
  videoUrl: string;
  subtitleUrl?: string;
  thumbnailUrl?: string;
  posterJpgUrl?: string;
  wijkSlug?: string;
  personId?: string;
  fractieledenIds?: string[];
  isExplainer?: boolean;
  category?: string;
  date?: string;
}

const WijkDetail = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const { settings: party } = usePartySettings();
  const [belOpen, setBelOpen] = useState(false);

  // Synchronous initial fallback wijk resolution for instant First Paint & Core Web Vitals
  const initialWijk = useMemo<WijkItem | null>(() => {
    if (!slug) return null;
    const cleanSlug = slug.toLowerCase();
    const mapped = LEGACY_SLUG_MAP[cleanSlug] || HOOGEVEEN_LEGACY_SLUG_MAP[cleanSlug] || cleanSlug;

    const hoogeveenMatch = HOOGEVEEN_WIJKEN_PRESET.find(
      (w) => w.slug.toLowerCase() === mapped || w.slug.toLowerCase() === cleanSlug
    );
    if (hoogeveenMatch && party.mapPreset === "hoogeveen") {
      return {
        id: hoogeveenMatch.slug,
        slug: hoogeveenMatch.slug,
        naam: hoogeveenMatch.naam,
        type: hoogeveenMatch.type === "wijk" ? "Wijk" : "Kern",
        gemeente: "Hoogeveen",
        cbsWijkCode: hoogeveenMatch.cbsWijkCode,
        beschrijving: hoogeveenMatch.korteOmschrijving,
        keywords: hoogeveenMatch.keywords,
        vertegenwoordiger: null,
      } as WijkItem;
    }

    const found = BUURTKAART_WIJKEN.find(
      (w) => w.slug.toLowerCase() === mapped || w.slug.toLowerCase() === cleanSlug
    );
    if (!found) {
      if (hoogeveenMatch) {
        return {
          id: hoogeveenMatch.slug,
          slug: hoogeveenMatch.slug,
          naam: hoogeveenMatch.naam,
          type: hoogeveenMatch.type === "wijk" ? "Wijk" : "Kern",
          gemeente: "Hoogeveen",
          cbsWijkCode: hoogeveenMatch.cbsWijkCode,
          beschrijving: hoogeveenMatch.korteOmschrijving,
          keywords: hoogeveenMatch.keywords,
          vertegenwoordiger: null,
        } as WijkItem;
      }
      return null;
    }
    return {
      id: found.slug,
      slug: found.slug,
      naam: found.naam,
      type: found.type,
      gemeente: found.gemeente,
      bannerUrl: found.bannerUrl,
      heroBannerUrl: found.heroBannerUrl || found.bannerUrl,
      beschrijving: found.beschrijving,
      vertegenwoordiger: found.vertegenwoordiger,
    } as WijkItem;
  }, [slug, party.mapPreset]);

  const [wijk, setWijk] = useState<WijkItem | null>(initialWijk);
  const [loading, setLoading] = useState(!initialWijk);
  const [error, setError] = useState<string | null>(null);
  const [videos, setVideos] = useState<WijkVideo[]>([]);
  const [wijkNews, setWijkNews] = useState<NewsItem[]>([]);
  const [dossiersLoading, setDossiersLoading] = useState(true);
  const [wijkDossiers, setWijkDossiers] = useState<Dossier[]>([]);
  const [selectedHoofddossierSlug, setSelectedHoofddossierSlug] = useState<string | null>(null);
  const [subSearch, setSubSearch] = useState("");
  const [subSort, setSubSort] = useState<"az" | "za" | "docs-desc" | "docs-asc">("az");
  const [subPageSize, setSubPageSize] = useState<number>(10);
  const [subPage, setSubPage] = useState<number>(1);

  const handleHelpClick = () => {
    if (!wijk) return;
    const targetPath = `/dashboard?applyWijk=${encodeURIComponent(wijk.slug)}`;
    if (isAuthenticated) {
      navigate(targetPath);
    } else {
      navigate(`/login?redirect=${encodeURIComponent(targetPath)}`);
    }
  };

  // 1. Fetch core wijk info & quick media immediately
  useEffect(() => {
    if (!slug) return;
    if (initialWijk) {
      setWijk((prev) => prev || initialWijk);
      setLoading(false);
      const initDesc =
        stripHtmlForMeta(initialWijk.beschrijving || "", 160) ||
        `Informatie, speerpunten en nieuws voor ${initialWijk.naam} in de gemeente ${party.municipalityName}.`;
      updateClientSeoHead(
        {
          title: `${initialWijk.naam} (${initialWijk.type || "Wijk/Kern"}) | ${party.partyName}`,
          description: initDesc,
          ogTitle: `${initialWijk.naam} - Lokale plannen & speerpunten`,
          ogDescription: initDesc,
          ogImage: initialWijk.bannerUrl || initialWijk.heroBannerUrl,
          ogImageAlt: initialWijk.naam,
          ogType: "website",
          canonicalUrl: buildCanonicalUrl(`/wijken-en-kernen/${initialWijk.slug}`, party),
        },
        party
      );
    } else {
      setLoading(true);
    }
    setError(null);

    // Fetch dynamic wijk data from backend (non-blocking revalidation)
    fetch(`/api/wijken/${slug}`)
      .then(async (res) => {
        if (!res.ok) {
          if (!initialWijk) throw new Error("Wijk of kern niet gevonden");
          return null;
        }
        return res.json().catch(() => null);
      })
      .then((data: WijkItem | null) => {
        if (!data) return;
        setWijk(data);
        const wijkDesc =
          stripHtmlForMeta(data.beschrijving || "", 160) ||
          `Informatie, speerpunten en nieuws voor ${data.naam} in de gemeente ${party.municipalityName}.`;
        updateClientSeoHead(
          {
            title: `${data.naam} (${data.type || "Wijk/Kern"}) | ${party.partyName}`,
            description: wijkDesc,
            ogTitle: `${data.naam} - Lokale plannen & speerpunten`,
            ogDescription: wijkDesc,
            ogImage: data.bannerUrl || data.heroBannerUrl,
            ogImageAlt: data.naam,
            ogType: "website",
            canonicalUrl: buildCanonicalUrl(`/wijken-en-kernen/${data.slug || slug}`, party),
          },
          party
        );
        setLoading(false);
      })
      .catch((err) => {
        if (!initialWijk) {
          setError(err.message);
          setLoading(false);
        }
      });

    // Fetch videos for this wijk
    fetch(`/api/videos?wijkSlug=${slug}`)
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then(setVideos)
      .catch(() => setVideos([]));

    // Fetch news exclusively linked to this wijk
    fetch(`/api/news?wijkSlug=${slug}`)
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then((data) => {
        if (Array.isArray(data)) setWijkNews(data);
      })
      .catch(() => setWijkNews([]));
  }, [slug]);

  const combinedMediaItems = useMemo(() => {
    const items: Array<
      | { kind: "video"; sortTime: number; item: WijkVideo }
      | { kind: "news"; sortTime: number; item: NewsItem }
    > = [];
    for (const v of videos || []) {
      const t = new Date(v.date || 0).getTime();
      items.push({ kind: "video", sortTime: isNaN(t) ? 0 : t, item: v });
    }
    for (const n of wijkNews || []) {
      const t = new Date(n.createdAt || n.date || 0).getTime();
      items.push({ kind: "news", sortTime: isNaN(t) ? 0 : t, item: n });
    }
    return items.sort((a, b) => b.sortTime - a.sortTime);
  }, [videos, wijkNews]);

  // 2. Fetch dossiers asynchronously in background (deferred lazy-load)
  useEffect(() => {
    if (!slug) return;
    setDossiersLoading(true);
    setWijkDossiers([]);
    setSelectedHoofddossierSlug(null);
    setSubSearch("");
    setSubPage(1);

    const token = localStorage.getItem("auth_token") || localStorage.getItem("token");
    const controller = new AbortController();

    fetch(`/api/council/dossiers?wijkSlug=${encodeURIComponent(slug)}&limit=50`, {
      signal: controller.signal,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    })
      .then((res) => (res.ok ? res.json().catch(() => ({ dossiers: [] })) : { dossiers: [] }))
      .then((data) => {
        if (data && Array.isArray(data.dossiers)) {
          setWijkDossiers(data.dossiers);
          if (data.dossiers.length > 0) {
            setSelectedHoofddossierSlug(data.dossiers[0].slug || data.dossiers[0].id);
          }
        }
      })
      .catch((err) => {
        if (err.name !== "AbortError") {
          console.warn("[WIJK DOSSIERS FETCH ERROR]:", err);
          setWijkDossiers([]);
        }
      })
      .finally(() => {
        setDossiersLoading(false);
      });

    return () => controller.abort();
  }, [slug]);

  if (loading) {
    return (
      <div className="container py-24 text-center">
        <RefreshCw className="w-8 h-8 animate-spin mx-auto text-accent mb-4" />
        <p className="text-muted-foreground text-sm">Wijkgegevens laden...</p>
      </div>
    );
  }

  if (error || !wijk) {
    const readableName = (slug ?? "")
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");

    return (
      <div className="container py-24">
        <Link
          to="/wijken-en-kernen"
          className="inline-flex items-center gap-2 text-accent text-xs uppercase tracking-widest mb-8 hover:text-accent/80"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Terug naar overzicht
        </Link>
        <div className="max-w-2xl">
          <div className="text-xs uppercase tracking-[0.3em] text-accent mb-3">Wijk / kern</div>
          <h1 className="font-display text-5xl md:text-7xl mb-6 border-gold-line pb-5">
            {readableName || "Onbekend gebied"}
          </h1>
          <p className="text-lg text-muted-foreground mb-6">
            Voor dit gebied is nog geen specifieke wijkpagina aangemaakt of gepubliceerd in het
            beheerderspaneel. Laat ons gerust weten wat er bij u in de buurt speelt!
          </p>
          <Button asChild className="bg-primary hover:bg-primary/90">
            <Link to="/contact">Neem contact op met de fractie</Link>
          </Button>
        </div>
      </div>
    );
  }

  const rep = wijk.vertegenwoordiger;
  const repFullName = rep ? `${rep.voornaam} ${rep.achternaam}`.trim() : "";
  const repRole =
    rep?.rol ||
    (wijk.type === "Wijk" ? "Wijkvertegenwoordiger" : "Kernvertegenwoordiger");

  // Determine active banner background: Prioritize custom bannerUrl, then heroBannerUrl, then fallback
  const activeBannerUrl = (
    (wijk.bannerUrl && wijk.bannerUrl.trim() && wijk.bannerUrl !== "/assets/hero-banner.webp" && wijk.bannerUrl !== "/assets/steenwijk-aerial.webp" ? wijk.bannerUrl.trim() : null) ||
    (wijk.heroBannerUrl && wijk.heroBannerUrl.trim() && wijk.heroBannerUrl !== "/assets/steenwijk-aerial.webp" && wijk.heroBannerUrl !== "/assets/hero-banner.webp" ? wijk.heroBannerUrl.trim() : null) ||
    wijk.bannerUrl?.trim() ||
    wijk.heroBannerUrl?.trim() ||
    "/assets/steenwijk-aerial.webp"
  );
  const isBannerBundled = activeBannerUrl.startsWith("/assets/") && !activeBannerUrl.includes("/uploads/");
  const bannerWebp = isBannerBundled ? activeBannerUrl.replace(/\.(jpg|jpeg|png)$/i, ".webp") : null;

  const repFoto = rep?.fotoUrl?.trim() || "";
  const isRepBundled = repFoto.startsWith("/assets/") && !repFoto.includes("/uploads/");
  const repWebp = isRepBundled ? repFoto.replace(/\.(jpg|jpeg|png)$/i, ".webp") : null;

  const facebookUrl = formatSocialUrl("facebook", rep?.socials?.facebook);
  const instagramUrl = formatSocialUrl("instagram", rep?.socials?.instagram);
  const linkedinUrl = formatSocialUrl("linkedin", rep?.socials?.linkedin);
  const twitterUrl = formatSocialUrl("twitter", rep?.socials?.twitter);
  const telegramUrl = formatSocialUrl("telegram", rep?.socials?.telegram);
  const tiktokUrl = formatSocialUrl("tiktok", rep?.socials?.tiktok);

  const hasAnySocial =
    facebookUrl || instagramUrl || linkedinUrl || twitterUrl || telegramUrl || tiktokUrl;

  return (
    <div>
      {/* ========================================================
          HERO BANNER MET ACHTERGRONDFOTO
          ======================================================== */}
      <section className="relative w-full min-h-[320px] md:min-h-[420px] flex items-center overflow-hidden border-b border-accent/30 bg-black">
        <picture className="absolute inset-0 w-full h-full">
          {bannerWebp && <source srcSet={bannerWebp} type="image/webp" />}
          <img
            src={activeBannerUrl}
            alt={`Achtergrond van ${wijk.naam}`}
            className="w-full h-full object-cover opacity-80"
            // @ts-expect-error fetchpriority is standard HTML attribute
            fetchpriority="high"
            decoding="async"
            width="1200"
            height="420"
            onError={(e) => {
              const target = e.target as HTMLImageElement;
              if (target.src && !target.src.endsWith("/assets/steenwijk-aerial.jpg")) {
                target.src = "/assets/steenwijk-aerial.jpg";
              }
            }}
          />
        </picture>
        <div className="absolute inset-0 bg-gradient-to-r from-black/80 via-black/55 to-black/25" />
        <div className="absolute inset-0 bg-gradient-to-t from-background via-transparent to-transparent" />

        <div className="relative container z-10 py-12 md:py-16 flex flex-col justify-between h-full">
          <Link
            to="/wijken-en-kernen"
            className="inline-flex items-center gap-2 text-accent text-xs uppercase tracking-widest hover:text-accent/80 w-fit mb-8"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Terug naar wijken en kernen
          </Link>

          <div className="grid md:grid-cols-2 gap-8 items-center">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 border border-accent/40 bg-black/60 backdrop-blur rounded mb-4">
                <MapPin className="w-3 h-3 text-accent" />
                <span className="text-xs uppercase tracking-[0.25em] text-accent font-semibold">
                  {wijk.type === "Kern" ? "Kern" : "Wijk"}
                </span>
              </div>
              <h1 className="font-display text-5xl md:text-7xl lg:text-8xl text-white tracking-tight leading-none mb-3">
                {wijk.naam}
              </h1>
            </div>

            <div className="bg-black/40 backdrop-blur border border-white/10 p-6 rounded-lg">
              <div className="text-[10px] uppercase tracking-widest text-accent mb-2 font-semibold">
                Over {wijk.naam}
              </div>
              <p className="text-sm md:text-base text-white/90 leading-relaxed">
                {wijk.beschrijving ||
                  `${wijk.naam} is een belangrijk onderdeel van ${party.municipalityName}. ${party.partyName} zet zich actief in voor de leefbaarheid, veiligheid en het behoud van voorzieningen.`}
              </p>
            </div>
          </div>
        </div>
      </section>

      <div className="container py-12 md:py-16 space-y-20">
        {/* ========================================================
            WIJK-/KERNVERTEGENWOORDIGER + FEITEN & CIJFERS
            ======================================================== */}
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-stretch">
          {/* Vertegenwoordiger Card */}
          {rep ? (
            <article className="group relative bg-card border border-border overflow-hidden hover-lift flex flex-col justify-between rounded-lg shadow-sm">
              <div className="absolute top-3 left-3 z-10 px-3 py-1 bg-black/80 backdrop-blur border border-accent text-[10px] uppercase tracking-widest text-accent font-semibold rounded">
                {repRole}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] md:grid-cols-[200px_1fr]">
                {/* Foto */}
                <div className="aspect-[4/5] sm:aspect-auto sm:h-full overflow-hidden bg-muted relative">
                  {repFoto ? (
                    <picture className="w-full h-full">
                      {repWebp && <source srcSet={repWebp} type="image/webp" />}
                      <img
                        src={repFoto}
                        alt={`${repFullName} - ${repRole}`}
                        loading="lazy"
                        decoding="async"
                        width="200"
                        height="250"
                        className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = "/assets/silhouette.webp";
                        }}
                      />
                    </picture>
                  ) : (
                    <div className="w-full h-full min-h-[200px] flex items-center justify-center bg-muted text-muted-foreground">
                      <User className="w-10 h-10" />
                    </div>
                  )}
                </div>

                {/* Info */}
                <div className="p-6 md:p-7 flex flex-col justify-between">
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-accent mb-1 font-semibold">
                      Uw aanspreekpunt
                    </div>
                    <h2 className="font-display text-3xl md:text-4xl mb-3">{repFullName}</h2>
                    <p className="text-sm text-muted-foreground leading-relaxed mb-5">
                      {rep.beschrijving ||
                        `${rep.voornaam} is uw aanspreekpunt in ${wijk.naam}. Signalen, ideeën en knelpunten worden rechtstreeks besproken en ingebracht bij de fractie.`}
                    </p>

                    {/* Email contact */}
                    {rep.email && (
                      <div className="mb-4">
                        <a
                          href={`mailto:${rep.email}`}
                          className="inline-flex items-center gap-2 text-xs text-accent hover:text-accent/80 transition-colors font-medium break-all"
                        >
                          <Mail className="w-4 h-4 shrink-0" />
                          {rep.email}
                        </a>
                      </div>
                    )}

                    {/* Social Media icons */}
                    {hasAnySocial && (
                      <div className="flex flex-wrap items-center gap-2 mb-6 pt-1">
                        {facebookUrl && (
                          <a
                            href={facebookUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Facebook"
                            title="Facebook"
                            className="w-8 h-8 rounded flex items-center justify-center border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
                          >
                            <Facebook className="w-4 h-4" />
                          </a>
                        )}
                        {instagramUrl && (
                          <a
                            href={instagramUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Instagram"
                            title="Instagram"
                            className="w-8 h-8 rounded flex items-center justify-center border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
                          >
                            <Instagram className="w-4 h-4" />
                          </a>
                        )}
                        {linkedinUrl && (
                          <a
                            href={linkedinUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="LinkedIn"
                            title="LinkedIn"
                            className="w-8 h-8 rounded flex items-center justify-center border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
                          >
                            <Linkedin className="w-4 h-4" />
                          </a>
                        )}
                        {twitterUrl && (
                          <a
                            href={twitterUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Twitter / X"
                            title="Twitter / X"
                            className="w-8 h-8 rounded flex items-center justify-center border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
                          >
                            <Twitter className="w-4 h-4" />
                          </a>
                        )}
                        {telegramUrl && (
                          <a
                            href={telegramUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Telegram"
                            title="Telegram"
                            className="w-8 h-8 rounded flex items-center justify-center border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
                          >
                            <Send className="w-4 h-4" />
                          </a>
                        )}
                        {tiktokUrl && (
                          <a
                            href={tiktokUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="TikTok"
                            title="TikTok"
                            className="w-8 h-8 rounded flex items-center justify-center border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
                          >
                            <Video className="w-4 h-4" />
                          </a>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Belafspraak action */}
                  <Button
                    onClick={() => setBelOpen(true)}
                    variant="outline"
                    className="border-accent text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold w-fit gap-2"
                  >
                    <Phone className="w-3.5 h-3.5" /> Belafspraak inplannen
                  </Button>
                </div>
              </div>
            </article>
          ) : (
            <article className="bg-card border border-dashed border-border p-8 rounded-lg flex flex-col justify-between hover-lift">
              <div>
                <div className="w-12 h-12 rounded-full bg-accent/10 border border-accent/30 flex items-center justify-center text-accent mb-4">
                  <User className="w-6 h-6" />
                </div>
                <div className="text-[10px] uppercase tracking-widest text-accent mb-1 font-semibold">
                  {wijk.type === "Wijk" ? "Wijkvertegenwoordiger" : "Kernvertegenwoordiger"}
                </div>
                <h2 className="font-display text-3xl mb-3">Aanspreekpunt gezocht</h2>
                <p className="text-sm text-muted-foreground leading-relaxed mb-6">
                  Voor {wijk.naam} is er momenteel nog geen vaste vertegenwoordiger geregistreerd.
                  Woont u hier en wilt u meedenken met {party.partyName}, of heeft u een actuele
                  kwestie die u wilt aankaarten?
                </p>
              </div>

              <div className="flex flex-wrap gap-3 pt-4 border-t border-border">
                <Button asChild className="bg-primary hover:bg-primary/90 text-xs">
                  <Link to="/contact">Stel een vraag aan de fractie</Link>
                </Button>
                <Button
                  onClick={handleHelpClick}
                  className="bg-accent text-accent-foreground hover:bg-accent/90 text-xs font-semibold shadow-sm"
                >
                  <HeartHandshake className="w-3.5 h-3.5 mr-1.5" /> Ik wil helpen
                </Button>
                <Button
                  onClick={() => setBelOpen(true)}
                  variant="outline"
                  className="border-accent text-accent hover:bg-accent hover:text-accent-foreground text-xs"
                >
                  <Phone className="w-3.5 h-3.5 mr-1" /> Belafspraak maken
                </Button>
              </div>
            </article>
          )}

          {/* Feiten & Speerpunten */}
          <article className="bg-card border border-border p-6 md:p-8 flex flex-col justify-between hover-lift rounded-lg">
            <div>
              <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
                <BarChart3 className="w-3.5 h-3.5" /> Lokaal Profiel
              </div>
              <h3 className="font-display text-3xl mb-5 border-gold-line pb-3">
                Prioriteiten in {wijk.naam}
              </h3>

              <dl className="grid grid-cols-2 gap-x-5 gap-y-4 mb-6">
                {DEFAULT_CIJFERS.map((c) => (
                  <div key={c.label} className="border-l-2 border-accent/40 pl-3">
                    <dt className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">
                      {c.label}
                    </dt>
                    <dd className="font-display text-xl text-foreground leading-none mb-1">
                      {c.waarde}
                    </dd>
                    <div className="text-[10px] text-muted-foreground/80 leading-tight">
                      {c.gemeente} · {c.nederland}
                    </div>
                  </div>
                ))}
              </dl>
            </div>

            <div className="pt-4 border-t border-border flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-widest text-muted-foreground">
                {party.partyName}{party.partyShortName ? ` (${party.partyShortName})` : ""} — {wijk.gemeente || party.municipalityName}
              </span>
              <Link
                to="/standpunten"
                className="text-xs text-accent hover:underline inline-flex items-center gap-1"
              >
                Lees onze standpunten <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
          </article>
        </section>

        {/* ========================================================
            MEDIA & NIEUWS UIT DEZE WIJK / KERN (SAMENGEVOEGD BLOK)
            ======================================================== */}
        {combinedMediaItems.length > 0 ? (
          <CarouselSection
            icon={<Newspaper className="w-3.5 h-3.5" />}
            eyebrow="Media & Wat speelt er"
            title={`Nieuws & video's uit ${wijk.naam}`}
            ctaHref="/nieuws"
            ctaLabel="Algemeen nieuws"
          >
            {combinedMediaItems.map((entry) => {
              if (entry.kind === "video") {
                const v = entry.item;
                const isExplainer = Boolean(v.isExplainer);
                const memberId = isExplainer ? undefined : (v.fractieledenIds?.[0] || v.personId);
                const displayTitle = isExplainer ? v.title : (v.burgerraadslidTitle || v.title);
                const effectivePoster =
                  getVideoThumbnail(v.videoUrl, v.thumbnailUrl, v.id, memberId) ||
                  v.posterJpgUrl ||
                  `/uploads/thumbnails/video-${v.id}.webp`;
                const eyebrowLabel = isExplainer
                  ? `Explainer${v.category && v.category.toLowerCase() !== "explainer" ? ` • ${v.category}` : ""}${v.date ? ` • ${v.date}` : ""}`
                  : `Video${v.category ? ` • ${v.category}` : ""}${v.date ? ` • ${v.date}` : ""}`;

                return (
                  <CarouselItem key={`video-${v.id}`} className="md:basis-1/2 lg:basis-1/3">
                    <div className="bg-card border border-border h-full flex flex-col hover-lift overflow-hidden rounded-lg">
                      <div className="aspect-video bg-black flex-shrink-0 relative overflow-hidden">
                        <VideoPlayer
                          url={v.videoUrl}
                          title={displayTitle}
                          poster={effectivePoster}
                          subtitleUrl={v.subtitleUrl}
                          hasBurnedSubtitles={Boolean((v as any).hasBurnedSubtitles)}
                          videoId={v.id}
                          memberId={memberId}
                          className="w-full h-full"
                        />
                      </div>
                      <div className="p-5 flex flex-col flex-1 justify-between">
                        <div>
                          <div className="text-[10px] uppercase tracking-widest text-accent mb-2 flex items-center gap-1.5">
                            <Video className="w-3 h-3" />
                            <span>{eyebrowLabel}</span>
                          </div>
                          <h3 className="font-display text-lg mb-2 leading-snug">
                            <Link to={`/video/${v.id}`} className="hover:text-accent transition-colors">
                              {displayTitle}
                            </Link>
                          </h3>
                          {v.description && (
                            <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
                              {v.description}
                            </p>
                          )}
                        </div>
                        <Link
                          to={`/video/${v.id}`}
                          className="text-xs text-accent hover:underline inline-flex items-center gap-1 mt-2"
                        >
                          {isExplainer ? "Bekijk explainer" : "Bekijk video"} <ArrowRight className="w-3 h-3" />
                        </Link>
                      </div>
                    </div>
                  </CarouselItem>
                );
              }

              const n = entry.item;
              const rawImg = n.thumbnailUrl || n.headerUrl || n.image || "/assets/steenwijk-aerial.webp";
              const imgAttrs = getResponsiveImageAttrs(rawImg, {
                sizes: "(max-width: 768px) 92vw, (max-width: 1024px) 46vw, 380px",
                widths: [400, 640],
                defaultWidth: 640,
                fallback: "/assets/steenwijk-aerial.webp",
              });

              return (
                <CarouselItem key={`news-${n.id}`} className="md:basis-1/2 lg:basis-1/3">
                  <Link
                    to={`/nieuws/${n.id}`}
                    className="bg-card border border-border h-full flex flex-col hover-lift overflow-hidden rounded-lg"
                  >
                    <div className="aspect-video overflow-hidden bg-muted shrink-0">
                      <img
                        src={imgAttrs.src}
                        srcSet={imgAttrs.srcSet}
                        sizes={imgAttrs.sizes}
                        alt={n.title}
                        loading="lazy"
                        decoding="async"
                        className="w-full h-full object-cover transition-transform duration-700 hover:scale-105"
                        onError={(e) => {
                          const el = e.target as HTMLImageElement;
                          el.srcset = "";
                          if (!el.dataset.fallback && imgAttrs.fallbackSrc && el.src !== imgAttrs.fallbackSrc) {
                            el.dataset.fallback = "1";
                            el.src = imgAttrs.fallbackSrc;
                          } else {
                            el.src = "/assets/steenwijk-aerial.webp";
                          }
                        }}
                      />
                    </div>
                    <div className="p-5 flex flex-col flex-1 justify-between">
                      <div>
                        <div className="text-[10px] uppercase tracking-widest text-accent mb-2 flex items-center gap-1.5">
                          <Newspaper className="w-3 h-3" />
                          <span>Nieuws{n.category ? ` • ${n.category}` : ""}</span>
                        </div>
                        <h3 className="font-display text-lg mb-2 leading-snug">
                          <FormattedMathText text={n.title} />
                        </h3>
                        <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
                          <FormattedMathText text={n.excerpt || n.description || ""} />
                        </p>
                      </div>
                      <span className="text-xs text-accent inline-flex items-center gap-1 mt-3">
                        Lees artikel <ArrowRight className="w-3 h-3" />
                      </span>
                    </div>
                  </Link>
                </CarouselItem>
              );
            })}
          </CarouselSection>
        ) : (
          <section className="space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
                  <Newspaper className="w-3.5 h-3.5" /> Media & Wat speelt er
                </div>
                <h2 className="font-display text-4xl md:text-5xl border-gold-line pb-4">
                  Nieuws & video's uit {wijk.naam}
                </h2>
              </div>
              <Button
                asChild
                variant="outline"
                className="border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold"
              >
                <Link to="/nieuws">
                  Algemeen nieuws <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </div>
            <div className="bg-card/60 border border-dashed border-border rounded-2xl p-8 text-center">
              <Newspaper className="w-8 h-8 mx-auto text-accent/60 mb-3" />
              <h3 className="font-display text-xl mb-1 text-foreground">Geen specifiek wijkverslag of video</h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto mb-4">
                Er zijn momenteel geen nieuwsartikelen of video's specifiek gekoppeld aan {wijk.naam}. Algemene gemeente-updates en fractiestandpunten vindt u in het nieuwsoverzicht.
              </p>
              <Button asChild variant="outline" size="sm" className="text-xs border-accent text-accent hover:bg-accent hover:text-accent-foreground">
                <Link to="/nieuws">Bekijk Algemeen Nieuws</Link>
              </Button>
            </div>
          </section>
        )}

        {/* ========================================================
            HOOFDDOSSIERS & SUBDOSSIERS IN DEZE WIJK / KERN
            ======================================================== */}
        {dossiersLoading ? (
          <section className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5" /> Lopende zaken & raadsstukken
                </div>
                <h2 className="font-display text-3xl md:text-4xl border-gold-line pb-2 flex items-center gap-3">
                  <span>Dossiers in {wijk.naam}</span>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-sans font-medium bg-accent/15 text-accent border border-accent/30 animate-pulse">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Dossiers inladen...
                  </span>
                </h2>
                <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
                  De gekoppelde raadsdossiers, thema's en stukken voor {wijk.naam} worden asynchroon op de achtergrond ingeladen...
                </p>
              </div>

              <Button
                asChild
                variant="outline"
                className="border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold shrink-0"
              >
                <Link to="/raadspaneel?tab=dossiers">
                  Volledig Raadsarchief <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </div>

            {/* Skeletons for Hoofddossiers Tabs */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="bg-card border border-border rounded-2xl overflow-hidden animate-pulse flex flex-col justify-between"
                >
                  <div className="aspect-[16/10] w-full bg-muted/80 relative" />
                  <div className="p-2.5 space-y-1.5">
                    <div className="h-3 bg-muted rounded-md w-3/4" />
                    <div className="h-2 bg-muted/60 rounded-md w-1/2" />
                  </div>
                </div>
              ))}
            </div>

            {/* Skeleton for active preview container */}
            <div className="bg-card border border-border rounded-3xl p-6 sm:p-7 space-y-6 shadow-xs animate-pulse">
              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-5 pb-5 border-b border-border">
                <div className="flex items-start gap-4">
                  <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-muted/80 shrink-0" />
                  <div className="space-y-2 flex-1">
                    <div className="h-3 bg-muted rounded-md w-40" />
                    <div className="h-6 bg-muted rounded-md w-64" />
                    <div className="h-3 bg-muted/60 rounded-md w-80" />
                  </div>
                </div>
                <div className="h-9 w-44 bg-muted rounded-xl shrink-0" />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {Array.from({ length: 3 }).map((_, si) => (
                  <div key={si} className="bg-background border border-border rounded-2xl overflow-hidden p-4 space-y-3">
                    <div className="aspect-[16/9] w-full bg-muted/80 rounded-xl" />
                    <div className="h-4 bg-muted rounded-md w-3/4" />
                    <div className="h-3 bg-muted/60 rounded-md w-full" />
                    <div className="h-8 bg-muted/40 rounded-xl w-full mt-2" />
                  </div>
                ))}
              </div>
            </div>
          </section>
        ) : wijkDossiers.length > 0 ? (
          <section className="space-y-6">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5" /> Lopende zaken & raadsstukken
                </div>
                <h2 className="font-display text-3xl md:text-4xl border-gold-line pb-2">
                  Dossiers in {wijk.naam}
                </h2>
                <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
                  Klik op een hoofddossier om direct alle bijbehorende subdossiers en raadsstukken specifiek voor {wijk.naam} te bekijken.
                </p>
              </div>

              <Button
                asChild
                variant="outline"
                className="border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold shrink-0"
              >
                <Link to="/raadspaneel?tab=dossiers">
                  Volledig Raadsarchief <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </div>

            {/* Hoofddossiers Tabs / Selector Tiles with Thumbnails */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {wijkDossiers.map((d) => {
                const isSelected = selectedHoofddossierSlug === (d.slug || d.id);
                return (
                  <button
                    key={d.id || d.slug}
                    onClick={() => {
                      if (selectedHoofddossierSlug === (d.slug || d.id)) {
                        setSelectedHoofddossierSlug(null);
                      } else {
                        setSelectedHoofddossierSlug(d.slug || d.id);
                        setSubPage(1);
                        setSubSearch("");
                        setTimeout(() => {
                          document.getElementById("active-wijk-hoofddossier-view")?.scrollIntoView({ behavior: "smooth", block: "start" });
                        }, 50);
                      }
                    }}
                    className={`text-left rounded-2xl border transition-all flex flex-col justify-between relative overflow-hidden cursor-pointer group ${
                      isSelected
                        ? "bg-card border-accent shadow-md ring-2 ring-accent/40"
                        : "bg-card border-border hover:border-accent/40 hover:shadow-xs"
                    }`}
                  >
                    {/* Thumbnail banner */}
                    <div className="relative aspect-[16/10] w-full overflow-hidden bg-muted">
                      <img
                        src={d.thumbnail}
                        alt={d.title}
                        className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
                      <div className="absolute top-2 right-2">
                        <span className="text-[10px] font-bold px-1.5 py-0.5 bg-black/60 text-white backdrop-blur-xs rounded-md border border-white/20">
                          {d.documentCount} {d.documentCount === 1 ? "stuk" : "st."}
                        </span>
                      </div>
                      <div className="absolute bottom-1.5 left-2 right-2 flex items-center justify-between">
                        <span className="text-[10px] font-semibold flex items-center gap-1 text-white/90">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isSelected ? "bg-accent ring-2 ring-white/50" : "bg-white/50"
                            }`}
                          />
                          {d.subdossiers?.length || 0} subdossiers
                        </span>
                        {isSelected && (
                          <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-accent text-accent-foreground">
                            Open
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="p-2.5">
                      <h4 className={`font-bold text-xs line-clamp-2 leading-tight ${isSelected ? "text-accent" : "text-foreground"}`}>
                        {d.title}
                      </h4>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Active Hoofddossier Overview & Subdossiers Grid (Only shown when clicked/selected) */}
            {(() => {
              if (!selectedHoofddossierSlug) {
                return (
                  <div className="bg-card/60 border border-dashed border-border rounded-3xl p-7 text-center space-y-3">
                    <div className="w-12 h-12 rounded-2xl bg-accent/10 border border-accent/20 flex items-center justify-center mx-auto text-accent shadow-2xs">
                      <FolderTree className="w-6 h-6" />
                    </div>
                    <h4 className="font-bold text-sm sm:text-base text-foreground">
                      Kies een hoofddossier om de subdossiers te bekijken
                    </h4>
                    <p className="text-xs text-muted-foreground max-w-md mx-auto leading-relaxed">
                      Klik op een van de {wijkDossiers.length} hoofddossiers hierboven om alle bijbehorende subdossiers, deelonderwerpen en raadsstukken voor {wijk.naam} uit te klappen.
                    </p>
                  </div>
                );
              }

              const activeHoofddossier = wijkDossiers.find(
                (d) => (d.slug || d.id) === selectedHoofddossierSlug
              );

              if (!activeHoofddossier) return null;

              const allSubs = activeHoofddossier.subdossiers || [];
              
              // Filter by search query
              const query = (subSearch || "").toLowerCase().trim();
              const filteredSubs = allSubs.filter((sub) => {
                if (!query) return true;
                return (
                  (sub?.title && String(sub.title).toLowerCase().includes(query)) ||
                  (sub?.description && String(sub.description).toLowerCase().includes(query)) ||
                  (sub?.tags && sub.tags.some((t) => t && String(t).toLowerCase().includes(query)))
                );
              });

              // Sort
              const sortedSubs = [...filteredSubs].sort((a, b) => {
                if (subSort === "az") {
                  return a.title.localeCompare(b.title, "nl", { sensitivity: "base" });
                }
                if (subSort === "za") {
                  return b.title.localeCompare(a.title, "nl", { sensitivity: "base" });
                }
                if (subSort === "docs-desc") {
                  const countA = a.documentCount ?? 0;
                  const countB = b.documentCount ?? 0;
                  if (countB !== countA) return countB - countA;
                  return a.title.localeCompare(b.title, "nl", { sensitivity: "base" });
                }
                if (subSort === "docs-asc") {
                  const countA = a.documentCount ?? 0;
                  const countB = b.documentCount ?? 0;
                  if (countA !== countB) return countA - countB;
                  return a.title.localeCompare(b.title, "nl", { sensitivity: "base" });
                }
                return 0;
              });

              // Pagination calculations
              const totalPages = Math.max(1, Math.ceil(sortedSubs.length / subPageSize));
              const currentPage = Math.min(Math.max(1, subPage), totalPages);
              const startIndex = (currentPage - 1) * subPageSize;
              const paginatedSubs = sortedSubs.slice(startIndex, startIndex + subPageSize);

              const getPageNumbers = () => {
                if (totalPages <= 7) {
                  return Array.from({ length: totalPages }, (_, i) => i + 1);
                }
                if (currentPage <= 4) {
                  return [1, 2, 3, 4, 5, "...", totalPages];
                }
                if (currentPage >= totalPages - 3) {
                  return [1, "...", totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages];
                }
                return [1, "...", currentPage - 1, currentPage, currentPage + 1, "...", totalPages];
              };

              const scrollToSubdossiers = () => {
                document.getElementById("subdossiers-wijk-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
              };

              return (
                <div id="active-wijk-hoofddossier-view" className="bg-card border border-border rounded-3xl p-6 sm:p-7 space-y-6 shadow-xs">
                  {/* Active Hoofddossier Banner with Thumbnail */}
                  <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-5 pb-5 border-b border-border">
                    <div className="flex items-start gap-4">
                      <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden shrink-0 border border-border shadow-xs">
                        <img
                          src={activeHoofddossier.thumbnail}
                          alt={activeHoofddossier.title}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-gradient-to-t from-black/50 to-transparent" />
                      </div>
                      <div className="space-y-1">
                        <div className="flex items-center gap-2 text-xs font-semibold text-accent">
                          <FolderTree className="w-4 h-4" />
                          <span>Geselecteerd hoofddossier voor {wijk.naam}</span>
                        </div>
                        <h3 className="text-xl sm:text-2xl font-bold text-foreground">
                          {activeHoofddossier.title}
                        </h3>
                        <p className="text-xs text-muted-foreground max-w-2xl leading-relaxed">
                          {activeHoofddossier.description ||
                            `Bekijk alle specifieke deelonderwerpen en raadsstukken die spelen in ${wijk.naam}.`}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setSelectedHoofddossierSlug(null)}
                        className="h-9 text-xs rounded-xl border-border text-muted-foreground hover:text-foreground hover:bg-muted"
                        title="Sluit en klap subdossiers in"
                      >
                        <ChevronUp className="w-3.5 h-3.5 mr-1" />
                        Inklappen
                      </Button>

                      <Button
                        asChild
                        size="sm"
                        className="bg-accent hover:bg-accent/90 text-accent-foreground text-xs font-semibold rounded-xl h-9"
                      >
                        <Link
                          to={`/raadspaneel?tab=dossiers&dossier=${encodeURIComponent(
                            activeHoofddossier.slug || activeHoofddossier.id
                          )}&wijk=${encodeURIComponent(wijk.naam)}`}
                        >
                          <FileText className="w-3.5 h-3.5 mr-1.5" />
                          Open in Raadspaneel ({activeHoofddossier.documentCount})
                        </Link>
                      </Button>
                    </div>
                  </div>

                  {/* Subdossiers Section */}
                  <div id="subdossiers-wijk-section" className="space-y-4">
                    {/* Header with Title and Sorting / Filter / Pagination Controls */}
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div>
                        <h4 className="text-sm sm:text-base font-bold text-foreground flex items-center gap-2">
                          <FolderTree className="w-4 h-4 text-accent" />
                          Subdossiers binnen {activeHoofddossier.title} ({allSubs.length})
                        </h4>
                        <span className="text-xs text-muted-foreground">
                          Onderwerpen en stukken betrekking hebbend op {wijk.naam}
                        </span>
                      </div>

                      {/* Controls Bar */}
                      {allSubs.length > 0 && (
                        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                          {/* Search */}
                          <div className="relative min-w-[160px] sm:w-52 flex-1 sm:flex-none">
                            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                            <input
                              type="text"
                              value={subSearch}
                              onChange={(e) => {
                                setSubSearch(e.target.value);
                                setSubPage(1);
                              }}
                              placeholder="Zoek in subdossiers..."
                              className="w-full bg-background border border-border rounded-xl pl-8 pr-7 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:outline-hidden focus:border-accent"
                            />
                            {subSearch && (
                              <button
                                onClick={() => {
                                  setSubSearch("");
                                  setSubPage(1);
                                }}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                                title="Wis zoekopdracht"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {/* Sorteren */}
                          <div className="flex items-center gap-1.5 bg-background border border-border rounded-xl px-2.5 py-1.5 text-xs text-muted-foreground shadow-2xs shrink-0">
                            <ArrowUpDown className="w-3.5 h-3.5 text-accent shrink-0" />
                            <span className="text-[11px] font-medium hidden lg:inline">Sorteren:</span>
                            <select
                              id="select-wijk-subdossier-sort"
                              value={subSort}
                              onChange={(e) => {
                                setSubSort(e.target.value as "az" | "za" | "docs-desc" | "docs-asc");
                                setSubPage(1);
                              }}
                              className="bg-transparent text-foreground text-xs font-semibold focus:outline-hidden cursor-pointer"
                              aria-label="Sorteer subdossiers"
                            >
                              <option value="az">A tot Z</option>
                              <option value="za">Z tot A</option>
                              <option value="docs-desc">Documenten (meeste)</option>
                              <option value="docs-asc">Documenten (minste)</option>
                            </select>
                          </div>

                          {/* Items per page selector (10 [standard], 20, 50) */}
                          <div className="flex items-center gap-1.5 bg-background border border-border rounded-xl px-2.5 py-1.5 text-xs text-muted-foreground shadow-2xs shrink-0">
                            <span className="text-[11px] font-medium hidden sm:inline">Per pagina:</span>
                            <select
                              id="select-wijk-subdossiers-per-page"
                              value={subPageSize}
                              onChange={(e) => {
                                setSubPageSize(Number(e.target.value));
                                setSubPage(1);
                              }}
                              className="bg-transparent text-foreground text-xs font-semibold focus:outline-hidden cursor-pointer"
                              aria-label="Aantal subdossiers per pagina"
                            >
                              <option value={10}>10</option>
                              <option value={20}>20</option>
                              <option value={50}>50</option>
                            </select>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Active Filter Indicator */}
                    {subSearch && (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground pt-1">
                        <span>Gefilterd op: <strong className="text-foreground">"{subSearch}"</strong></span>
                        <span className="text-[11px]">({sortedSubs.length} van {allSubs.length} subdossiers)</span>
                        <button
                          onClick={() => {
                            setSubSearch("");
                            setSubPage(1);
                          }}
                          className="text-accent hover:underline inline-flex items-center gap-1 font-semibold ml-1 cursor-pointer"
                        >
                          <X className="w-3 h-3" /> Wis filter
                        </button>
                      </div>
                    )}

                    {/* Subdossiers Content */}
                    {allSubs.length === 0 ? (
                      <div className="p-6 text-center bg-background border border-border rounded-2xl">
                        <p className="text-xs text-muted-foreground">
                          Geen specifieke subdossiers ingedeeld; alle {activeHoofddossier.documentCount} stukken vallen onder het algemene thema.
                        </p>
                        <Button asChild size="sm" variant="outline" className="mt-3 text-xs">
                          <Link
                            to={`/raadspaneel?tab=dossiers&dossier=${encodeURIComponent(
                              activeHoofddossier.slug || activeHoofddossier.id
                            )}&wijk=${encodeURIComponent(wijk.naam)}`}
                          >
                            Bekijk stukken in Raadspaneel
                          </Link>
                        </Button>
                      </div>
                    ) : paginatedSubs.length === 0 ? (
                      <div className="p-8 text-center bg-background border border-border rounded-2xl space-y-3">
                        <FolderTree className="w-8 h-8 text-muted-foreground/40 mx-auto" />
                        <p className="text-sm font-semibold text-foreground">
                          Geen subdossiers gevonden
                        </p>
                        <p className="text-xs text-muted-foreground max-w-md mx-auto">
                          Er zijn geen subdossiers gevonden die overeenkomen met de zoekopdracht &quot;{subSearch}&quot;.
                        </p>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setSubSearch("");
                            setSubPage(1);
                          }}
                          className="rounded-xl text-xs"
                        >
                          <X className="w-3.5 h-3.5 mr-1.5" />
                          Wis zoekopdracht
                        </Button>
                      </div>
                    ) : (
                      <div className="space-y-6">
                        {/* Subdossiers Grid */}
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                          {paginatedSubs.map((sub, sIdx) => {
                            const subThumbnail =
                              sub.thumbnail ||
                              getSubdossierClientThumbnail(
                                sub.title,
                                activeHoofddossier.title,
                                activeHoofddossier.thumbnail
                              );
                            // Docs in this subdossier
                            const subTitle = String(sub?.title || "").toLowerCase();
                            const subDocs = (activeHoofddossier.documents || []).filter(
                              (sd) =>
                                (sd.subdossier || "Algemeen").toLowerCase() === subTitle ||
                                (sd.subdossier || "").toLowerCase().includes(subTitle)
                            );

                            return (
                              <div
                                key={sub.id || sub.slug || sIdx}
                                className="group bg-background border border-border hover:border-accent/50 rounded-2xl overflow-hidden transition-all flex flex-col justify-between shadow-2xs hover:shadow-xs"
                              >
                                <div>
                                  {/* Subdossier Thumbnail Banner */}
                                  <div className="relative aspect-[16/9] w-full overflow-hidden bg-muted">
                                    <img
                                      src={subThumbnail}
                                      alt={sub.title}
                                      className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                                    />
                                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent" />
                                    <div className="absolute top-2 left-2">
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-black/60 text-white backdrop-blur-xs border border-white/20 flex items-center gap-1">
                                        <FolderTree className="w-3 h-3 text-accent" /> Subdossier
                                      </span>
                                    </div>
                                    <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between text-white text-[11px]">
                                      <span className="font-semibold drop-shadow-xs flex items-center gap-1">
                                        <FileText className="w-3 h-3 text-accent" />
                                        {sub.documentCount} {sub.documentCount === 1 ? "stuk" : "stukken"}
                                      </span>
                                      {sub.uploadedCount > 0 && (
                                        <span className="font-bold text-emerald-300 drop-shadow-xs flex items-center gap-1">
                                          <CheckCircle2 className="w-3 h-3" />
                                          {sub.uploadedCount} PDF's
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="p-4">
                                    <h5 className="font-bold text-sm text-foreground group-hover:text-accent transition-colors mb-1.5">
                                      {sub.title}
                                    </h5>

                                    {sub.description && (
                                      <p className="text-xs text-muted-foreground line-clamp-2 mb-3 leading-relaxed">
                                        {sub.description}
                                      </p>
                                    )}

                                    {/* Document title preview */}
                                    {subDocs.length > 0 && (
                                      <div className="p-2.5 rounded-xl bg-muted/40 border border-border/50 space-y-1 mb-3">
                                        <div className="text-[10px] font-semibold text-muted-foreground">
                                          Recente stukken in {wijk.naam}:
                                        </div>
                                        {subDocs.slice(0, 2).map((sd, sdi) => (
                                          <div
                                            key={sdi}
                                            className="text-[11px] text-foreground truncate flex items-center gap-1.5"
                                          >
                                            <FileText className="w-3 h-3 text-accent shrink-0" />
                                            <span className="truncate">{sd.titel}</span>
                                          </div>
                                        ))}
                                      </div>
                                    )}

                                    {/* Tags */}
                                    {sub.tags && sub.tags.length > 0 && (
                                      <div className="flex flex-wrap gap-1">
                                        {sub.tags.slice(0, 3).map((t, ti) => (
                                          <span
                                            key={ti}
                                            className="px-1.5 py-0.5 rounded text-[10px] bg-secondary text-secondary-foreground"
                                          >
                                            #{t}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>

                                <div className="p-4 pt-0 border-t border-border flex items-center justify-between gap-2 mt-2">
                                  <Button
                                    asChild
                                    size="sm"
                                    variant="outline"
                                    className="h-8 text-xs rounded-xl flex-1 border-accent/30 text-accent hover:bg-accent/15 font-semibold"
                                  >
                                    <Link
                                      to={`/raadspaneel?tab=dossiers&dossier=${encodeURIComponent(
                                        activeHoofddossier.slug || activeHoofddossier.id
                                      )}&subdossier=${encodeURIComponent(sub.slug)}&wijk=${encodeURIComponent(
                                        wijk.naam
                                      )}${wijk.type === "Kern" ? `&kern=${encodeURIComponent(wijk.naam)}` : ""}${
                                        subDocs.length > 0 ? `&doc=${encodeURIComponent(subDocs[0].bestandsnaam || subDocs[0].id || "")}` : ""
                                      }`}
                                    >
                                      Bekijk subdossier ({sub.documentCount})
                                      <ArrowRight className="w-3.5 h-3.5 ml-1" />
                                    </Link>
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* Subdossiers Pagination Navigation Bar */}
                        {totalPages > 1 && (
                          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 bg-background border border-border p-4 rounded-2xl shadow-2xs">
                            <div className="text-xs text-muted-foreground font-medium order-2 sm:order-1">
                              Pagina <span className="font-bold text-foreground">{currentPage}</span> van{" "}
                              <span className="font-bold text-foreground">{totalPages}</span>{" "}
                              <span className="hidden sm:inline">
                                ({sortedSubs.length} {sortedSubs.length === 1 ? "subdossier" : "subdossiers"} totaal)
                              </span>
                            </div>

                            <div className="flex items-center gap-1.5 order-1 sm:order-2 flex-wrap justify-center">
                              {/* First Page */}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setSubPage(1);
                                  scrollToSubdossiers();
                                }}
                                disabled={currentPage === 1}
                                className="h-8 w-8 p-0 rounded-xl"
                                title="Eerste pagina"
                              >
                                <ChevronsLeft className="w-4 h-4" />
                              </Button>

                              {/* Previous Page */}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setSubPage((p) => Math.max(1, p - 1));
                                  scrollToSubdossiers();
                                }}
                                disabled={currentPage === 1}
                                className="h-8 w-8 p-0 rounded-xl"
                                title="Vorige pagina"
                              >
                                <ChevronLeft className="w-4 h-4" />
                              </Button>

                              {/* Page Numbers */}
                              <div className="flex items-center gap-1">
                                {getPageNumbers().map((pageNum, pIdx) => {
                                  if (pageNum === "...") {
                                    return (
                                      <span
                                        key={`dots-${pIdx}`}
                                        className="px-1 text-xs text-muted-foreground font-semibold"
                                      >
                                        ...
                                      </span>
                                    );
                                  }

                                  const isCurrent = currentPage === pageNum;
                                  return (
                                    <Button
                                      key={`page-${pageNum}`}
                                      variant={isCurrent ? "default" : "outline"}
                                      size="sm"
                                      onClick={() => {
                                        setSubPage(Number(pageNum));
                                        scrollToSubdossiers();
                                      }}
                                      className={`h-8 min-w-[32px] px-2 text-xs font-semibold rounded-xl ${
                                        isCurrent
                                          ? "bg-accent text-accent-foreground hover:bg-accent/90"
                                          : "hover:bg-muted text-foreground"
                                      }`}
                                    >
                                      {pageNum}
                                    </Button>
                                  );
                                })}
                              </div>

                              {/* Next Page */}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setSubPage((p) => Math.min(totalPages, p + 1));
                                  scrollToSubdossiers();
                                }}
                                disabled={currentPage === totalPages}
                                className="h-8 w-8 p-0 rounded-xl"
                                title="Volgende pagina"
                              >
                                <ChevronRight className="w-4 h-4" />
                              </Button>

                              {/* Last Page */}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setSubPage(totalPages);
                                  scrollToSubdossiers();
                                }}
                                disabled={currentPage === totalPages}
                                className="h-8 w-8 p-0 rounded-xl"
                                title="Laatste pagina"
                              >
                                <ChevronsRight className="w-4 h-4" />
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </section>
        ) : (
          <section className="space-y-4">
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
                  <FileText className="w-3.5 h-3.5" /> Lopende zaken
                </div>
                <h2 className="font-display text-4xl md:text-5xl border-gold-line pb-4">
                  Dossiers in {wijk.naam}
                </h2>
              </div>
              <Button
                asChild
                variant="outline"
                className="border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold"
              >
                <Link to="/raadspaneel?tab=dossiers">
                  Alle dossiers <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </div>
            <div className="bg-card/60 border border-dashed border-border rounded-2xl p-8 text-center">
              <FileText className="w-8 h-8 mx-auto text-accent/60 mb-3" />
              <h3 className="font-display text-xl mb-1 text-foreground">Nog geen gekoppelde dossiers</h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto mb-4">
                Er zijn momenteel geen specifieke dossiers gekoppeld aan {wijk.naam}. Bekijk de gemeentebrede dossiers met netwerkgrafen en raadsstukken in het archief.
              </p>
              <Button asChild variant="outline" size="sm" className="text-xs border-accent text-accent hover:bg-accent hover:text-accent-foreground">
                <Link to="/raadspaneel?tab=dossiers">Bekijk Dossierarchief</Link>
              </Button>
            </div>
          </section>
        )}
        {/* ========================================================
            AUTOMATISCH GEKOPPELDE RAADSSTUKKEN (iBabs / NotuBiz)
            ======================================================== */}
        {Array.isArray(wijk.linkedCouncilTopics) && wijk.linkedCouncilTopics.length > 0 && (
          <section className="space-y-5">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
                  <Landmark className="w-3.5 h-3.5" /> Automatisch verdeeld uit het raadsinformatiesysteem
                </div>
                <h2 className="font-display text-3xl md:text-4xl border-gold-line pb-2">
                  Raadsstukken voor {wijk.naam}
                </h2>
                <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
                  Deze agendapunten en raadsstukken zijn automatisch herkend op basis van trefwoorden voor {wijk.naam}.
                </p>
              </div>
              <Button
                asChild
                variant="outline"
                className="border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold shrink-0"
              >
                <Link to="/raadspaneel">
                  Open Raadsportaal <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {wijk.linkedCouncilTopics.map((topic) => (
                <article
                  key={topic.id}
                  className="bg-card border border-border rounded-xl p-5 flex flex-col justify-between gap-4 hover:border-accent/50 transition-colors"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      {topic.meetingDate && (
                        <span className="inline-flex items-center gap-1 font-medium text-foreground/90 tabular-nums">
                          <CalIcon className="w-3 h-3 text-accent" />
                          {topic.meetingDate}
                        </span>
                      )}
                      {topic.meetingTitle && <span>· {topic.meetingTitle}</span>}
                      {topic.source && (
                        <span className="uppercase tracking-wider text-[10px] font-semibold text-accent">
                          · {topic.source}
                        </span>
                      )}
                    </div>

                    <h3 className="font-display text-lg text-foreground leading-snug">
                      {topic.title}
                    </h3>

                    {topic.assignedToName && (
                      <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-accent" />
                        <span>Woordvoerder fractie: <strong className="text-foreground">{topic.assignedToName}</strong></span>
                      </div>
                    )}
                  </div>

                  <div className="pt-3 border-t border-border/70 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {(topic.documents || []).slice(0, 3).map((doc, idx) => {
                        const href = doc.localUrl || doc.url;
                        if (!href) return null;
                        return (
                          <a
                            key={idx}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span className="max-w-[180px] truncate">{doc.title || "Raadsstuk (PDF)"}</span>
                          </a>
                        );
                      })}
                      {(!topic.documents || topic.documents.length === 0) && topic.sourceUrl && (
                        <a
                          href={topic.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Bekijk in raadsinformatiesysteem
                        </a>
                      )}
                    </div>
                    {typeof topic.documentCount === "number" && topic.documentCount > 0 && (
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {topic.documentCount} {topic.documentCount === 1 ? "bijlage" : "bijlagen"}
                      </span>
                    )}
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Automatisch gekoppelde provinciale stukken voor deze wijk/kern */}
        {Array.isArray(wijk.linkedProvincialDocuments) && wijk.linkedProvincialDocuments.length > 0 && (
          <section className="space-y-5">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-emerald-600 dark:text-emerald-400 mb-2 flex items-center gap-2">
                  <Building2 className="w-3.5 h-3.5" /> Automatisch verdeeld uit Provinciale Staten
                </div>
                <h2 className="font-display text-3xl md:text-4xl border-gold-line pb-2">
                  Provinciale stukken voor {wijk.naam}
                </h2>
                <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
                  Relevante statenstukken van Provincie {party.provinceName || "Drenthe"} die automatisch zijn gekoppeld aan {wijk.naam}.
                </p>
              </div>
              <Button
                asChild
                variant="outline"
                className="border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600 hover:text-white uppercase tracking-wider text-xs font-semibold shrink-0"
              >
                <Link to="/raadspaneel?tab=overijssel">
                  Open Provinciaal Archief <ArrowRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {wijk.linkedProvincialDocuments.map((doc) => {
                const href = doc.localUrl || doc.url;
                return (
                  <article
                    key={doc.id}
                    className="bg-card border border-border rounded-xl p-5 flex flex-col justify-between gap-4 hover:border-emerald-500/50 transition-colors"
                  >
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        {doc.datum && (
                          <span className="inline-flex items-center gap-1 font-medium text-foreground/90 tabular-nums">
                            <CalIcon className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                            {doc.datum}
                          </span>
                        )}
                        {doc.gremium && <span>· {doc.gremium}</span>}
                        {doc.provincie && (
                          <span className="uppercase tracking-wider text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                            · Provincie {doc.provincie}
                          </span>
                        )}
                      </div>

                      <h3 className="font-display text-lg text-foreground leading-snug">
                        {doc.titel}
                      </h3>

                      {doc.reden && (
                        <p className="text-xs text-muted-foreground line-clamp-2">
                          {doc.reden}
                        </p>
                      )}
                    </div>

                    <div className="pt-3 border-t border-border/70 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>{doc.localUrl ? "Open statenstuk (PDF)" : "Bekijk bij Provinciale Staten"}</span>
                          </a>
                        )}
                      </div>
                      {doc.scope && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                          {doc.scope}
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <BelafspraakDialog
        open={belOpen}
        onOpenChange={setBelOpen}
        defaultRaadslid={
          repFullName
            ? `${repFullName} — ${repRole} ${wijk.naam}`
            : `Fractie ${party.partyName}`
        }
      />
    </div>
  );
};

const CarouselSection = ({
  icon,
  eyebrow,
  title,
  ctaHref,
  ctaLabel = "Bekijk meer",
  children,
}: {
  icon: React.ReactNode;
  eyebrow: string;
  title: string;
  ctaHref: string;
  ctaLabel?: string;
  children: React.ReactNode;
}) => (
  <section>
    <div className="flex flex-wrap items-end justify-between mb-6 gap-4">
      <div>
        <div className="text-[10px] uppercase tracking-[0.3em] text-accent mb-2 flex items-center gap-2">
          {icon} {eyebrow}
        </div>
        <h2 className="font-display text-4xl md:text-5xl border-gold-line pb-4">{title}</h2>
      </div>
      {ctaHref && ctaHref !== "#" && (
        <Button
          asChild
          variant="outline"
          className="border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider text-xs font-semibold"
        >
          <Link to={ctaHref}>
            {ctaLabel} <ArrowRight className="w-3.5 h-3.5 ml-1" />
          </Link>
        </Button>
      )}
    </div>
    <Carousel opts={{ align: "start" }} className="relative">
      <CarouselContent>{children}</CarouselContent>
      <CarouselPrevious className="hidden md:flex -left-4" />
      <CarouselNext className="hidden md:flex -right-4" />
    </Carousel>
  </section>
);

export default WijkDetail;
