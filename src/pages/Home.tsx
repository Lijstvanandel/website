import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { ArrowRight, Users, Phone, Video, Home as HomeIcon, TreePine, Tractor, Coins, Landmark, Calendar as CalIcon, MapPin } from "lucide-react";
import { useEffect, useState, useRef, useMemo } from "react";
const heroBanner = "/assets/steenwijk-aerial.webp";
const sammyImg = "/assets/sammy.webp";
const lisaImg = "/assets/lisa.webp";
import { BelafspraakDialog } from "@/components/BelafspraakDialog";
import { HeroBuurtkaart } from "@/components/HeroBuurtkaart";
import { WijkItem } from "@/types/wijk";
import { BUURTKAART_WIJKEN, LEGACY_SLUG_MAP } from "@/data/defaultWijken";
import { HOOGEVEEN_WIJKEN_PRESET, HOOGEVEEN_LEGACY_SLUG_MAP } from "@/data/hoogeveenMapData";
import { usePartySettings } from "@/context/PartySettingsContext";
import { format, parseISO } from "date-fns";
import { nl } from "date-fns/locale";
import { FormattedMathText } from "@/utils/mathRenderer";
import { getInitialPublicSnapshot } from "@/lib/publicSnapshotClient";
import { getResponsiveImageAttrs, normalizeStaticAssetWebp } from "@/lib/imageOptimizer";
import { SpeerpuntItem } from "@/types/speerpunt";
import { DEFAULT_SPEERPUNTEN } from "@/data/defaultSpeerpunten";

const formatDateSafe = (dateStr?: string) => {
  if (!dateStr) return "";
  try {
    const parsed = parseISO(dateStr);
    return isNaN(parsed.getTime()) ? dateStr : format(parsed, "d MMM yyyy", { locale: nl });
  } catch {
    return dateStr;
  }
};

const normalizeSlug = (s: string): string => {
  const clean = String(s || "")
    .toLowerCase()
    .replace(/[,]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return LEGACY_SLUG_MAP[clean] || HOOGEVEEN_LEGACY_SLUG_MAP[clean] || clean;
};

const DEFAULT_FRACTIELEDEN = [
  { id: "1", name: "Sammy van Andel", role: "Fractievoorzitter", type: "Raadslid", imgUrl: sammyImg },
  { id: "2", name: "Lisa Mars", role: "Raadslid", type: "Raadslid", imgUrl: lisaImg },
  { id: "3", name: "Nathan ten Wolde", role: "Burgerraadslid", type: "Burgerraadslid", imgUrl: "/assets/nathan.webp" },
  { id: "4", name: "Chris van Andel", role: "Burgerraadslid", type: "Burgerraadslid", imgUrl: "/assets/chris.webp" },
];

const getInitials = (name: string) =>
  String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("") || "?";

const Home = () => {
  const { settings: party, isDefaultOsl } = usePartySettings();
  const initialSnap = getInitialPublicSnapshot();
  const [belOpen, setBelOpen] = useState(false);
  const [homeNews, setHomeNews] = useState<any[]>(
    initialSnap?.newsSummaries?.length ? initialSnap.newsSummaries : []
  );
  const [wijken, setWijken] = useState<WijkItem[]>(
    initialSnap?.wijken?.length ? initialSnap.wijken : []
  );
  const [fractieleden, setFractieleden] = useState<any[]>(
    initialSnap?.fractieleden?.length
      ? initialSnap.fractieleden
      : isDefaultOsl
        ? DEFAULT_FRACTIELEDEN
        : []
  );
  const [speerpunten, setSpeerpunten] = useState<SpeerpuntItem[]>(
    initialSnap?.speerpunten?.length
      ? initialSnap.speerpunten
      : isDefaultOsl
        ? DEFAULT_SPEERPUNTEN
        : []
  );
  const [hoveredWijkSlug, setHoveredWijkSlug] = useState<string | null>(null);
  const [bgLayerA, setBgLayerA] = useState<{ url: string; visible: boolean }>({ url: "", visible: false });
  const [bgLayerB, setBgLayerB] = useState<{ url: string; visible: boolean }>({ url: "", visible: false });
  const [activeBuffer, setActiveBuffer] = useState<"A" | "B" | null>(null);

  const hoverTimerRef = useRef<NodeJS.Timeout | null>(null);
  const unhoverTimerRef = useRef<NodeJS.Timeout | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    fetch("/api/news?summary=1")
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then((data) => {
        if (Array.isArray(data)) {
          const sorted = [...data].sort((a: any, b: any) => {
            const timeA = new Date(a.createdAt || a.date || 0).getTime();
            const timeB = new Date(b.createdAt || b.date || 0).getTime();
            if (isNaN(timeA) || isNaN(timeB) || timeA === timeB) {
              return (Number(b.id) || 0) - (Number(a.id) || 0);
            }
            return timeB - timeA;
          });
          setHomeNews(sorted);
        }
      })
      .catch(() => {});

    fetch("/api/wijken")
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setWijken(data);
        }
      })
      .catch(() => {});

    fetch("/api/fractieleden")
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then((data) => {
        if (Array.isArray(data)) {
          setFractieleden(data);
        }
      })
      .catch(() => {});

    fetch("/api/speerpunten")
      .then((res) => (res.ok ? res.json().catch(() => []) : []))
      .then((data) => {
        if (Array.isArray(data)) {
          setSpeerpunten(data);
        }
      })
      .catch(() => {});
  }, []);

  const handleWijkHover = (rawSlug: string | null) => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (unhoverTimerRef.current) {
      clearTimeout(unhoverTimerRef.current);
      unhoverTimerRef.current = null;
    }

    if (!rawSlug) {
      // Direct herstellen naar standaard Steenwijkerland weergave
      setHoveredWijkSlug(null);
    } else {
      const slug = normalizeSlug(rawSlug);
      // Korte debounce (60ms) voor rustig bewegen over polygonen
      hoverTimerRef.current = setTimeout(() => {
        setHoveredWijkSlug(slug);
      }, 60);
    }
  };

  useEffect(() => {
    const handler = (e: MessageEvent) => {
      if (!e.data || typeof e.data !== "object") return;
      if (e.data.type === "wijk-click" && typeof e.data.slug === "string") {
        navigate(`/wijken-en-kernen/${normalizeSlug(e.data.slug)}`);
      } else if (e.data.type === "wijk-hover" && typeof e.data.slug === "string") {
        handleWijkHover(e.data.slug);
      } else if (e.data.type === "wijk-unhover") {
        handleWijkHover(null);
      }
    };
    window.addEventListener("message", handler);
    return () => {
      window.removeEventListener("message", handler);
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (unhoverTimerRef.current) clearTimeout(unhoverTimerRef.current);
    };
  }, [navigate]);

  // Find hovered wijk strictly when hovering over the interactive map
  const hoveredWijk = hoveredWijkSlug
    ? (wijken.find((w) => normalizeSlug(w.slug) === hoveredWijkSlug) ||
       (party.mapPreset === "hoogeveen"
         ? HOOGEVEEN_WIJKEN_PRESET.find((w) => normalizeSlug(w.slug) === hoveredWijkSlug)
         : BUURTKAART_WIJKEN.find((w) => normalizeSlug(w.slug) === hoveredWijkSlug)))
    : null;

  const activeHeroImage = party.heroBackgroundUrl
    ? party.heroBackgroundUrl
    : isDefaultOsl
      ? heroBanner
      : "";
  const heroStatsToShow =
    Array.isArray(party.heroStats) && party.heroStats.length > 0
      ? party.heroStats
      : [
          { value: String(fractieleden.length || 1), label: "Fractieleden" },
          { value: String(wijken.length || 0), label: "Wijken & Dorpen" },
          { value: String(speerpunten.length || 0), label: "Speerpunten" },
          { value: "∞", label: "Lokale betrokkenheid" },
        ];

  useEffect(() => {
    // If not hovering, return to standard default hero background and clear dynamic layers
    if (!hoveredWijk) {
      setBgLayerA((prev) => ({ ...prev, visible: false }));
      setBgLayerB((prev) => ({ ...prev, visible: false }));
      setActiveBuffer(null);
      return;
    }

    // Prioritize custom uploaded or configured photos over default generic aerial photo
    const normHero = normalizeStaticAssetWebp(hoveredWijk.heroBannerUrl);
    const normBanner = normalizeStaticAssetWebp(hoveredWijk.bannerUrl);
    const customHero = (normHero && normHero !== "/assets/steenwijk-aerial.webp")
      ? normHero
      : null;
    const customBanner = (normBanner && normBanner !== "/assets/hero-banner.webp" && normBanner !== "/assets/steenwijk-aerial.webp")
      ? normBanner
      : null;

    const rawTargetUrl = customHero || customBanner;
    if (rawTargetUrl) {
      let cancelled = false;
      const optAttrs = getResponsiveImageAttrs(rawTargetUrl, {
        sizes: "100vw",
        widths: [768, 1280],
        defaultWidth: 1280,
        fallback: rawTargetUrl,
      });
      const activateLayer = (finalUrl: string) => {
        if (cancelled) return;
        if (activeBuffer === "A") {
          setBgLayerB({ url: finalUrl, visible: true });
          setBgLayerA((prev) => ({ ...prev, visible: false }));
          setActiveBuffer("B");
        } else {
          setBgLayerA({ url: finalUrl, visible: true });
          setBgLayerB((prev) => ({ ...prev, visible: false }));
          setActiveBuffer("A");
        }
      };
      // Preload optimized WebP image before fading to avoid any blank flash
      const img = new Image();
      img.onload = () => activateLayer(optAttrs.src);
      img.onerror = () => {
        if (optAttrs.fallbackSrc && optAttrs.fallbackSrc !== optAttrs.src) {
          const fb = new Image();
          fb.onload = () => activateLayer(optAttrs.fallbackSrc);
          fb.src = optAttrs.fallbackSrc;
        }
      };
      img.src = optAttrs.src;
      return () => {
        cancelled = true;
      };
    } else {
      setBgLayerA((prev) => ({ ...prev, visible: false }));
      setBgLayerB((prev) => ({ ...prev, visible: false }));
      setActiveBuffer(null);
    }
  }, [hoveredWijk]);

  return (
    <div className="relative">
      {/* HERO — Sticky reveal effect: blijft vastgepind onder de header terwijl de rest van de pagina eroverheen schuift */}
      <section
        aria-label="Introductie"
        className="sticky top-16 sm:top-[72px] lg:top-20 z-10 overflow-hidden pt-2 sm:pt-4 lg:pt-6 pb-6 sm:pb-8 lg:pb-12 bg-background transition-colors will-change-transform"
        onMouseLeave={() => handleWijkHover(null)}
      >
        {/* Standaard achtergrondfoto (eigen upload, OSL luchtfoto of neutrale huisstijl-gradient) */}
        {activeHeroImage ? (
          <picture className="absolute inset-0 w-full h-full pointer-events-none">
            {isDefaultOsl && !party.heroBackgroundUrl && (
              <source srcSet="/assets/steenwijk-aerial.webp" type="image/webp" />
            )}
            <img
              src={activeHeroImage}
              alt={`Sfeerbeeld ${party.municipalityName}`}
              width={1920}
              height={1080}
              // @ts-expect-error fetchpriority is standard HTML
              fetchpriority="high"
              decoding="async"
              className="w-full h-full object-cover pointer-events-none transition-transform duration-1000 ease-out"
              onError={(e) => {
                const img = e.target as HTMLImageElement;
                if (isDefaultOsl && !party.heroBackgroundUrl && !img.dataset.fb) {
                  img.dataset.fb = "1";
                  img.src = "/assets/steenwijk-aerial.jpg";
                } else {
                  img.style.display = "none";
                }
              }}
            />
          </picture>
        ) : (
          <div
            aria-hidden="true"
            className="absolute inset-0 w-full h-full pointer-events-none bg-gradient-to-br from-primary/40 via-background to-background"
          />
        )}

        {/* Dynamische hover achtergrondfoto Layer A met ultra-zachte crossfade */}
        {bgLayerA.url && (
          <img
            src={bgLayerA.url}
            alt={`Sfeerbeeld wijk of kern ${party.municipalityName}`}
            width={1280}
            height={720}
            decoding="async"
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none z-[1] transition-opacity duration-700 ease-in-out ${
              bgLayerA.visible ? "opacity-100" : "opacity-0"
            }`}
            style={{ willChange: "opacity" }}
          />
        )}

        {/* Dynamische hover achtergrondfoto Layer B met ultra-zachte crossfade */}
        {bgLayerB.url && (
          <img
            src={bgLayerB.url}
            alt={`Sfeerbeeld wijk of kern ${party.municipalityName}`}
            width={1280}
            height={720}
            decoding="async"
            className={`absolute inset-0 w-full h-full object-cover pointer-events-none z-[1] transition-opacity duration-700 ease-in-out ${
              bgLayerB.visible ? "opacity-100" : "opacity-0"
            }`}
            style={{ willChange: "opacity" }}
          />
        )}

        <div className="absolute inset-0 bg-gradient-to-r from-twente-black via-twente-black/85 to-transparent pointer-events-none z-[2]" />
        <div className="absolute inset-0 bg-gradient-to-t from-background via-transparent to-transparent pointer-events-none z-[2]" />

        <div className="container relative z-10 py-1 sm:py-2">
          <div className="grid lg:grid-cols-[1.1fr_1.3fr] xl:grid-cols-[1fr_1.2fr] gap-6 lg:gap-8 xl:gap-12 items-center">
            <div className="max-w-3xl space-y-3.5 sm:space-y-4 md:space-y-5">
              {/* Compacte badge direct onder de navbar */}
              <div className="inline-flex items-center gap-2 px-3 py-1 border border-accent/40 bg-twente-black/70 backdrop-blur rounded-xs transition-all duration-300">
                <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
                <span className="text-xs uppercase tracking-[0.25em] text-accent font-medium transition-opacity duration-300">
                  {hoveredWijk
                    ? `${String(hoveredWijk.type || "").toLowerCase() === "kern" || String(hoveredWijk.type || "").toLowerCase() === "dorp" ? "Dorp / Kern" : "Wijk"} in beeld — ${hoveredWijk.naam}`
                    : (party.heroBadgeText || `In de Gemeenteraad — ${party.municipalityName}`)}
                </span>
              </div>
              <h1 className="font-display text-4xl sm:text-5xl md:text-6xl lg:text-7xl xl:text-8xl leading-[0.93] tracking-tight">
                {party.heroHeadlineLine1 && <span className="block">{party.heroHeadlineLine1}</span>}
                {party.heroHeadlineLine2 && <span className="block text-gradient-gold">{party.heroHeadlineLine2}</span>}
                <span className="block text-primary">{party.heroHeadlineLine3 || party.partyName}</span>
              </h1>
              {party.heroDescription && (
                <p className="text-sm sm:text-base md:text-lg text-foreground/85 max-w-xl leading-relaxed">
                  {party.heroDescription}
                </p>
              )}
              <div className="flex flex-wrap gap-2.5 sm:gap-3 pt-1 sm:pt-2">
                <Button asChild size="default" className="sm:h-11 sm:px-6 bg-primary hover:bg-primary/90 uppercase tracking-wider font-semibold text-xs sm:text-sm">
                  <Link to="/standpunten">
                    Onze standpunten <ArrowRight className="w-4 h-4 ml-1.5" />
                  </Link>
                </Button>
                <Button asChild size="default" variant="outline" className="sm:h-11 sm:px-6 border-accent text-accent hover:bg-accent hover:text-accent-foreground uppercase tracking-wider font-semibold text-xs sm:text-sm">
                  <Link to="/fractie">
                    <Users className="w-4 h-4 mr-1.5" /> Ontmoet de fractie
                  </Link>
                </Button>
              </div>
            </div>

            {/* Buurtkaart: Direct interactief via lichte vector SVG met vloeiende crossfade */}
            <div className="hidden lg:block relative h-[460px] lg:h-[500px] xl:h-[550px]">
              <HeroBuurtkaart onWijkHover={handleWijkHover} />
            </div>
          </div>
        </div>
      </section>

      {/* VOORGRONDLAAG: Schuift bij omlaag scrollen over de sticky hero heen */}
      <div className="relative z-20 bg-background stadium-bg dark:shadow-[0_-20px_50px_rgba(0,0,0,0.7)] border-t border-accent/30 transition-colors">
        {/* Compacte stats bar */}
        <div aria-label="Kerncijfers" className="bg-twente-black/95 backdrop-blur-md border-b border-accent/20">
          <div className="container grid grid-cols-2 md:grid-cols-4 gap-px">
            {heroStatsToShow.map((s, idx) => (
              <div key={`${s.label}-${idx}`} className="px-3 py-2.5 sm:py-3.5 text-center bg-twente-black/50">
                <div className="font-display text-2xl sm:text-3xl text-gradient-gold">{s.value}</div>
                <div className="text-[9px] sm:text-[10px] uppercase tracking-[0.22em] text-muted-foreground mt-0.5">{s.label}</div>
              </div>
            ))}
          </div>
        </div>

        {/* FRACTIE & PERSOONLIJK GESPREK CTA */}
        <section className="container pt-8 sm:pt-10 pb-6 sm:pb-8">
        <div className="text-xs uppercase tracking-[0.3em] text-accent mb-2">Direct contact</div>
        <h2 className="font-display text-4xl sm:text-5xl md:text-6xl mb-6 sm:mb-8 border-gold-line pb-4">De fractie</h2>

        <div className="bg-card border border-accent/20 p-6 md:p-8 rounded-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 md:gap-6">
              {fractieleden.map((lid: any) => {
                const imgAttrs = lid.imgUrl
                  ? getResponsiveImageAttrs(lid.imgUrl, {
                      sizes: "(max-width: 640px) 92vw, (max-width: 1024px) 45vw, 280px",
                      widths: [400, 640, 960],
                      defaultWidth: 640,
                    })
                  : null;
                return (
                <Link
                  key={lid.id}
                  to={`/fractie/${lid.id}/videos`}
                  className="group flex flex-col bg-muted/20 border border-border/60 hover:border-accent/80 rounded-sm overflow-hidden transition-all hover-lift"
                >
                  <div className="relative aspect-[4/5] w-full bg-muted overflow-hidden border-b border-border/50">
                    {imgAttrs ? (
                      <img
                        src={imgAttrs.src}
                        srcSet={imgAttrs.srcSet}
                        sizes={imgAttrs.sizes}
                        alt={lid.name}
                        width={480}
                        height={600}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          const el = e.target as HTMLImageElement;
                          if (!el.dataset.fallback) {
                            el.dataset.fallback = "1";
                            el.srcset = "";
                            el.src = imgAttrs.fallbackSrc;
                          }
                        }}
                        className="w-full h-full object-cover object-top transition-transform duration-500 group-hover:scale-105"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-primary/25 via-muted to-background">
                        <div className="w-20 h-20 rounded-full bg-primary/20 border border-accent/40 flex items-center justify-center font-display text-2xl font-bold text-accent">
                          {getInitials(lid.name)}
                        </div>
                      </div>
                    )}
                    <div className="absolute top-2.5 left-2.5 px-2.5 py-0.5 bg-black/80 backdrop-blur border border-accent/50 text-[10px] uppercase tracking-widest text-accent font-semibold rounded-xs">
                      {lid.role || lid.type}
                    </div>
                  </div>
                  <div className="p-4 flex flex-col flex-1 justify-between text-center bg-card">
                    <div>
                      <div className="font-display text-lg sm:text-xl font-bold group-hover:text-accent transition-colors leading-snug">
                        {lid.name}
                      </div>
                    </div>
                    <div className="mt-3 pt-2.5 border-t border-border/40 text-[11px] uppercase tracking-widest text-accent font-semibold flex items-center justify-center gap-1.5 opacity-90 group-hover:opacity-100 transition-opacity">
                      <span>Bekijk meer</span>
                      <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                    </div>
                  </div>
                </Link>
                );
              })}
            </div>

            <div className="mt-6 pt-5 border-t border-border/60 flex flex-col md:flex-row items-center justify-between gap-4 text-center md:text-left px-2">
              <div className="space-y-1">
                <div className="flex items-center justify-center md:justify-start gap-2 text-xs sm:text-sm text-muted-foreground">
                  <Phone className="w-4 h-4 text-accent shrink-0" />
                  <span>
                    Spreek een raadslid of burgerraadslid op <strong className="text-foreground">woensdag, donderdag of vrijdag (19:00–21:00)</strong>
                  </span>
                </div>
                <div className="text-[11px] text-accent font-semibold tracking-wider uppercase md:pl-6">
                  Max. 30 minuten per gesprek
                </div>
              </div>
              <Button
                onClick={() => setBelOpen(true)}
                size="default"
                className="bg-primary hover:bg-primary/90 uppercase tracking-wider font-semibold shrink-0"
              >
                <Phone className="w-4 h-4 mr-1.5" /> Plan uw belafspraak
              </Button>
            </div>
          </div>
        </section>

      {/* FEATURE GRID / SPEERPUNTEN */}
      {speerpunten.length > 0 && (
      <section className="container pt-2 sm:pt-4 pb-6 sm:pb-8">
        <div className="text-xs uppercase tracking-[0.3em] text-accent mb-2.5">Waar wij voor staan</div>
        <h2 className="font-display text-4xl sm:text-5xl md:text-6xl mb-6 sm:mb-8 border-gold-line pb-4">Speerpunten</h2>
        <div
          className={`grid grid-cols-1 sm:grid-cols-2 ${
            speerpunten.length === 1
              ? "lg:grid-cols-1 max-w-md"
              : speerpunten.length === 2
                ? "lg:grid-cols-2"
                : speerpunten.length === 3
                  ? "lg:grid-cols-3"
                  : speerpunten.length === 4
                    ? "lg:grid-cols-4"
                    : "lg:grid-cols-5"
          } gap-3.5 sm:gap-4`}
        >
          {speerpunten.map((sp) => {
            const imgUrl = sp.imageUrl || "/assets/speerpunt-voorrang.webp";
            const isPresetAsset = imgUrl.startsWith("/assets/speerpunt-");
            const spAttrs = isPresetAsset
              ? getResponsiveImageAttrs(imgUrl, {
                  sizes: "(max-width: 640px) 92vw, (max-width: 1024px) 46vw, 260px",
                })
              : null;
            const validNrs = Array.isArray(sp.standpuntNrs)
              ? sp.standpuntNrs.map(Number).filter((n) => Number.isInteger(n) && n > 0)
              : [];
            const targetTo =
              validNrs.length > 0
                ? `/standpunten?hoofdstuk=${sp.hoofdstukNr}&standpunten=${validNrs.join(",")}`
                : `/standpunten?hoofdstuk=${sp.hoofdstukNr || 1}`;

            return (
              <Link
                key={sp.id || sp.title}
                to={targetTo}
                className="group flex flex-col justify-between bg-card border border-border/80 hover:border-accent/60 rounded-xs overflow-hidden hover-lift transition-all"
              >
                <div>
                  <div className="relative h-40 w-full overflow-hidden bg-black/20 border-b border-border/50">
                    <img
                      src={spAttrs ? spAttrs.src : imgUrl}
                      srcSet={spAttrs ? spAttrs.srcSet : undefined}
                      sizes={spAttrs ? spAttrs.sizes : undefined}
                      alt={sp.title}
                      width={600}
                      height={400}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        if (!e.currentTarget.src.endsWith("/assets/speerpunt-voorrang.webp")) {
                          e.currentTarget.srcset = "";
                          e.currentTarget.src = "/assets/speerpunt-voorrang.webp";
                        }
                      }}
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-75 group-hover:opacity-40 transition-opacity" />
                  </div>
                  <div className="p-4 sm:p-5">
                    <h3 className="font-display text-lg sm:text-xl font-bold mb-2 text-foreground group-hover:text-accent transition-colors leading-snug">
                      {sp.title}
                    </h3>
                    <p className="text-xs sm:text-[13px] text-muted-foreground leading-relaxed">
                      {sp.description}
                    </p>
                  </div>
                </div>
                <div className="px-4 pb-4 sm:px-5 sm:pb-5 pt-0 text-[11px] uppercase tracking-widest text-accent font-semibold flex items-center gap-1.5 group-hover:gap-2.5 transition-all">
                  Lees meer <ArrowRight className="w-3 h-3" />
                </div>
              </Link>
            );
          })}
        </div>
      </section>
      )}

      {/* NIEUWS */}
      <section className="container pt-2 sm:pt-4 pb-10 sm:pb-12">
        <div className="flex items-end justify-between gap-6 mb-10">
          <div>
            <div className="text-xs uppercase tracking-[0.3em] text-accent mb-3">Laatste berichten</div>
            <h2 className="font-display text-5xl md:text-6xl border-gold-line pb-4">Nieuws</h2>
          </div>
          <Link
            to="/nieuws"
            className="hidden sm:inline-flex text-xs uppercase tracking-widest text-accent items-center gap-2 hover:gap-3 transition-all"
          >
            Alle nieuws <ArrowRight className="w-3 h-3" />
          </Link>
        </div>
        {homeNews.length === 0 ? (
          <div className="bg-card border border-border/60 p-8 text-center text-muted-foreground rounded-xs">
            Er zijn op dit moment geen nieuwsberichten beschikbaar.
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {homeNews.slice(0, 4).map((n) => {
              const rawNewsImg = n.image || n.thumbnailUrl || n.headerUrl || (isDefaultOsl ? heroBanner : "");
              const newsAttrs = rawNewsImg
                ? getResponsiveImageAttrs(rawNewsImg, {
                    sizes: "(max-width: 640px) 92vw, (max-width: 1024px) 46vw, 320px",
                    widths: [400, 640],
                    defaultWidth: 640,
                    fallback: isDefaultOsl ? heroBanner : rawNewsImg,
                  })
                : null;
              return (
              <Link
                key={n.id}
                to={`/nieuws/${n.id}`}
                className="group bg-card border border-border hover-lift overflow-hidden flex flex-col"
              >
                <div className="aspect-[16/9] overflow-hidden bg-muted">
                  {newsAttrs ? (
                    <img
                      src={newsAttrs.src}
                      srcSet={newsAttrs.srcSet}
                      sizes={newsAttrs.sizes}
                      alt={n.title || "Nieuwsbericht"}
                      width={640}
                      height={360}
                      className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        const imgEl = e.target as HTMLImageElement;
                        imgEl.srcset = "";
                        if (!imgEl.dataset.fallback && newsAttrs.fallbackSrc && imgEl.src !== newsAttrs.fallbackSrc) {
                          imgEl.dataset.fallback = "1";
                          imgEl.src = newsAttrs.fallbackSrc;
                        } else if (isDefaultOsl) {
                          imgEl.src = heroBanner;
                        } else {
                          imgEl.style.display = "none";
                        }
                      }}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-primary/25 via-secondary/40 to-background">
                      <span className="font-display text-lg uppercase tracking-widest text-accent/70">
                        {party.partyShortName || party.partyName}
                      </span>
                    </div>
                  )}
                </div>
                <div className="p-5 flex flex-col flex-1">
                  <div className="flex items-center gap-2 text-[10px] uppercase tracking-widest text-accent mb-2">
                    <span>{n.category || "Nieuws"}</span>
                    <span className="text-muted-foreground flex items-center gap-1 ml-auto">
                      <CalIcon className="w-3 h-3" /> {formatDateSafe(n.date || n.createdAt)}
                    </span>
                  </div>
                  <h3 className="font-display text-xl mb-2 leading-tight line-clamp-2">
                    <FormattedMathText text={n.title} />
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed mb-4 line-clamp-3">
                    <FormattedMathText text={n.excerpt || n.description || ""} />
                  </p>
                  <div className="mt-auto text-[11px] uppercase tracking-widest text-accent flex items-center gap-1.5 group-hover:gap-2.5 transition-all">
                    Lees verder <ArrowRight className="w-3 h-3" />
                  </div>
                </div>
              </Link>
              );
            })}
          </div>
        )}
      </section>
      </div>

      <BelafspraakDialog open={belOpen} onOpenChange={setBelOpen} />
    </div>
  );
};

export default Home;
