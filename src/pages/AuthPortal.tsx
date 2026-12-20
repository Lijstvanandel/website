import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Users,
} from "lucide-react";
import { usePartySettings } from "@/context/PartySettingsContext";
import {
  DEFAULT_LOGIN_BENEFITS,
  DEFAULT_LOGIN_SETTINGS,
  LoginBenefitItem,
  LoginPageSettings,
} from "@/data/loginBenefits";
import { renderLoginBenefitIcon } from "@/components/admin/LoginBenefitsManager";
import { LoginFormPanel } from "./Login";
import { RegisterFormPanel } from "./Register";

type AuthMode = "login" | "register";

interface WaveTransitionState {
  from: AuthMode;
  to: AuthMode;
  id: number;
}

const WAVE_MIDPOINT_MS = 340;
const WAVE_TOTAL_MS = 780;

function isRegisterPathname(pathname: string): boolean {
  const clean = pathname.toLowerCase().replace(/\/+$/, "");
  return (
    clean === "/register" ||
    clean === "/registreren" ||
    clean === "/word-lid" ||
    clean === "/wordlid"
  );
}

/**
 * Full-card brand curtain overlay that glides smoothly from the active
 * brand panel across the card and settles onto the opposite side.
 */
function AuthWaveCurtain({
  direction,
  isDesktop,
}: {
  direction: "ltr" | "rtl";
  isDesktop: boolean;
}) {
  const startX = isDesktop
    ? direction === "ltr"
      ? "-58.33%"
      : "58.33%"
    : direction === "ltr"
    ? "-100%"
    : "100%";
  const endX = isDesktop
    ? direction === "ltr"
      ? "58.33%"
      : "-58.33%"
    : direction === "ltr"
    ? "100%"
    : "-100%";

  return (
    <motion.div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-30 overflow-hidden"
      initial={{ opacity: 1 }}
      animate={{ opacity: [1, 1, 1, 0] }}
      transition={{
        duration: WAVE_TOTAL_MS / 1000,
        times: [0, 0.45, 0.88, 1],
        ease: "linear",
      }}
    >
      {/* Primary brand sliding curtain */}
      <motion.div
        className="absolute inset-0 bg-primary shadow-[0_0_32px_rgba(0,0,0,0.28)]"
        initial={{ x: startX }}
        animate={{ x: [startX, "0%", endX] }}
        transition={{
          duration: WAVE_TOTAL_MS / 1000,
          times: [0, 0.44, 1],
          ease: [0.65, 0, 0.35, 1],
        }}
      >
        <div
          className="absolute inset-0"
          style={{
            background:
              "radial-gradient(circle at 20% 16%, hsl(var(--accent) / 0.16), transparent 50%), linear-gradient(155deg, rgba(255,255,255,0.04) 0%, rgba(0,0,0,0.24) 100%)",
          }}
        />
      </motion.div>
    </motion.div>
  );
}

/**
 * Clean ambient surface gradient inside the brand panel (no decorative globe graphics).
 */
function BrandBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 20% 16%, hsl(var(--accent) / 0.16), transparent 50%), linear-gradient(155deg, rgba(255,255,255,0.04) 0%, rgba(0,0,0,0.24) 100%)",
        }}
      />
    </div>
  );
}

export default function AuthPortal() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefersReducedMotion = useReducedMotion();
  const { settings: party, isDefaultOsl } = usePartySettings();

  const routeMode: AuthMode = isRegisterPathname(location.pathname) ? "register" : "login";
  const [displayedMode, setDisplayedMode] = useState<AuthMode>(routeMode);
  const [waveTransition, setWaveTransition] = useState<WaveTransitionState | null>(null);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1024 : true
  );
  const [duesAmount, setDuesAmount] = useState<number>(12.0);

  const midTimerRef = useRef<number | null>(null);
  const endTimerRef = useRef<number | null>(null);
  const transitionSeqRef = useRef(0);
  const displayedModeRef = useRef<AuthMode>(displayedMode);
  displayedModeRef.current = displayedMode;

  // Dynamic login/membership benefits carousel shared in the brand curtain
  const [benefits, setBenefits] = useState<LoginBenefitItem[]>(() =>
    isDefaultOsl ? DEFAULT_LOGIN_BENEFITS : []
  );
  const [loginSettings, setLoginSettings] = useState<LoginPageSettings>(() =>
    isDefaultOsl
      ? DEFAULT_LOGIN_SETTINGS
      : {
          ...DEFAULT_LOGIN_SETTINGS,
          sectionSubtitle: `Als lid van ${party.partyName} staat u dicht bij de lokale politiek van ${party.municipalityName} en bouwt u actief mee aan een betrokken en sterke gemeenschap.`,
        }
  );
  const [activeSlide, setActiveSlide] = useState(0);
  const [isPaused, setIsPaused] = useState(false);

  useEffect(() => {
    const onResize = () => setIsDesktop(window.innerWidth >= 1024);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    let mounted = true;
    fetch("/api/login-benefits")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!mounted || !data) return;
        if (Array.isArray(data.benefits) && data.benefits.length > 0) {
          const sorted = [...data.benefits].sort(
            (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)
          );
          setBenefits(sorted);
        }
        if (data.settings) {
          setLoginSettings((prev) => ({ ...prev, ...data.settings }));
        }
      })
      .catch(() => {
        // Keep defaults on network error
      });
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (isPaused || !loginSettings.autoPlay || benefits.length <= 1) return;
    const interval = Math.max(2000, Number(loginSettings.autoPlayIntervalMs) || 5000);
    const timer = window.setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % benefits.length);
    }, interval);
    return () => window.clearInterval(timer);
  }, [isPaused, loginSettings.autoPlay, loginSettings.autoPlayIntervalMs, benefits.length]);

  // Trigger the liquid-wave curtain transition whenever routeMode changes
  useEffect(() => {
    const currentMode = displayedModeRef.current;
    if (routeMode === currentMode) return;

    if (midTimerRef.current) window.clearTimeout(midTimerRef.current);
    if (endTimerRef.current) window.clearTimeout(endTimerRef.current);

    if (prefersReducedMotion) {
      setDisplayedMode(routeMode);
      setWaveTransition(null);
      return;
    }

    const nextId = ++transitionSeqRef.current;
    setWaveTransition({ from: currentMode, to: routeMode, id: nextId });

    midTimerRef.current = window.setTimeout(() => {
      setDisplayedMode(routeMode);
    }, WAVE_MIDPOINT_MS);

    endTimerRef.current = window.setTimeout(() => {
      setWaveTransition((curr) => (curr && curr.id === nextId ? null : curr));
    }, WAVE_TOTAL_MS);

    return () => {
      if (midTimerRef.current) window.clearTimeout(midTimerRef.current);
      if (endTimerRef.current) window.clearTimeout(endTimerRef.current);
    };
  }, [routeMode, prefersReducedMotion]);

  const redirectUrl = searchParams.get("redirect");

  const handleSwitchMode = useCallback(
    (target: AuthMode) => {
      if (target === routeMode) return;
      const suffix = redirectUrl ? `?redirect=${encodeURIComponent(redirectUrl)}` : "";
      navigate(target === "register" ? `/registreren${suffix}` : `/login${suffix}`);
    },
    [navigate, redirectUrl, routeMode]
  );

  const isLoginView = displayedMode === "login";
  const isTransitionCovering = Boolean(waveTransition && displayedMode === waveTransition.from);
  const partyLogo = party.logoDarkUrl || party.logoUrl;

  return (
    <div className="container max-w-6xl mx-auto py-8 sm:py-12 lg:py-16 px-4">
      <div className="relative rounded-[28px] overflow-hidden bg-card border border-border/80 shadow-2xl min-h-[640px]">
        {/* Organic curved wave overlay during /login <-> /register transition */}
        {waveTransition && (
          <AuthWaveCurtain
            key={waveTransition.id}
            direction={waveTransition.to === "register" ? "ltr" : "rtl"}
            isDesktop={isDesktop}
          />
        )}

        {/* Mobile compact mode switcher & brand banner (< lg) */}
        <div className="lg:hidden relative overflow-hidden bg-primary text-white px-6 py-7">
          <BrandBackdrop />
          <div className="relative z-10 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                {partyLogo ? (
                  <img
                    src={partyLogo}
                    alt={party.partyName}
                    className="h-8 w-8 rounded-lg object-contain bg-white/10 p-1 shrink-0"
                  />
                ) : (
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-accent/20 !text-accent font-display text-sm shrink-0">
                    {(party.partyShortName || party.partyName).slice(0, 3)}
                  </span>
                )}
                <span className="text-sm font-semibold text-white/95 truncate">
                  {party.partyName}
                </span>
              </div>
              <div className="inline-flex items-center rounded-lg bg-black/25 p-1 border border-white/15 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSwitchMode("login")}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    routeMode === "login"
                      ? "bg-accent text-accent-foreground shadow-xs"
                      : "text-white/80 hover:text-white"
                  }`}
                >
                  Inloggen
                </button>
                <button
                  type="button"
                  onClick={() => handleSwitchMode("register")}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                    routeMode === "register"
                      ? "bg-accent text-accent-foreground shadow-xs"
                      : "text-white/80 hover:text-white"
                  }`}
                >
                  Word lid
                </button>
              </div>
            </div>

            <div className="pt-1">
              <h1 className="text-3xl font-display tracking-wide !text-white text-balance">
                {isLoginView ? "Welkom terug" : "Sluit u aan"}
              </h1>
              <p className="text-sm text-white/80 mt-1 leading-relaxed">
                {isLoginView
                  ? `Uw persoonlijke ledenportaal voor ${party.municipalityName}.`
                  : `Word lid van ${party.partyName} en bouw mee aan ${party.municipalityName}.`}
              </p>
            </div>
          </div>
        </div>

        {/* Desktop 2-column split stage (lg+) + Mobile form content */}
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch lg:min-h-[660px]">
          {/* BRAND PANEL (Desktop Left for Login, Right for Register) */}
          <aside
            className={`hidden lg:flex lg:col-span-5 relative flex-col justify-between bg-primary text-white p-9 xl:p-11 overflow-hidden ${
              isLoginView ? "lg:order-1" : "lg:order-2"
            }`}
            onMouseEnter={() => setIsPaused(true)}
            onMouseLeave={() => setIsPaused(false)}
          >
            <BrandBackdrop />

            {/* Brand lockup */}
            <div className="relative z-10 flex items-center gap-3">
              {partyLogo ? (
                <img
                  src={partyLogo}
                  alt={party.partyName}
                  className="h-9 w-9 rounded-xl object-contain bg-white/10 p-1.5 border border-white/15 shrink-0"
                />
              ) : (
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-accent/20 !text-accent border border-accent/30 font-display text-base shrink-0">
                  {(party.partyShortName || party.partyName).slice(0, 3)}
                </span>
              )}
              <span className="text-sm font-semibold tracking-wide text-white/95">
                {party.partyName}
              </span>
            </div>

            {/* Center animated editorial copy + carousel / membership overview */}
            <motion.div
              key={`brand-${displayedMode}`}
              initial={prefersReducedMotion ? false : { opacity: 0, x: isLoginView ? -16 : 16 }}
              animate={{
                opacity: isTransitionCovering ? 0 : 1,
                x: isTransitionCovering ? (isLoginView ? -12 : 12) : 0,
              }}
              transition={{ duration: 0.34, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 my-8 space-y-6"
            >
              {isLoginView ? (
                <>
                  <div className="space-y-2.5">
                    <h1 className="text-4xl xl:text-5xl font-display tracking-wide !text-white leading-[1.04] text-balance">
                      Welkom terug
                    </h1>
                    <p className="text-sm text-white/80 leading-relaxed max-w-sm">
                      {loginSettings.sectionSubtitle ||
                        `Log in op het ledenportaal van ${party.partyName} en blijf direct betrokken bij ${party.municipalityName}.`}
                    </p>
                  </div>

                  {/* Integrated Voordelen als lid carousel */}
                  {benefits.length > 0 && (
                    <div className="space-y-3 pt-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold tracking-wide text-accent">
                          {loginSettings.sectionTitle || "Voordelen als lid"}
                        </span>
                        {benefits.length > 1 && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setActiveSlide(
                                  (prev) => (prev - 1 + benefits.length) % benefits.length
                                )
                              }
                              className="w-7 h-7 rounded-lg border border-white/20 bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
                              aria-label="Vorig voordeel"
                            >
                              <ChevronLeft className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setActiveSlide((prev) => (prev + 1) % benefits.length)
                              }
                              className="w-7 h-7 rounded-lg border border-white/20 bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer"
                              aria-label="Volgend voordeel"
                            >
                              <ChevronRight className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="relative overflow-hidden rounded-2xl border border-white/15 bg-black/20 backdrop-blur-sm">
                        <div
                          className="flex transition-transform duration-500 ease-out"
                          style={{ transform: `translateX(-${activeSlide * 100}%)` }}
                        >
                          {benefits.map((benefit, index) => (
                            <div key={benefit.id || index} className="w-full shrink-0">
                              {(benefit.imageUrl || isDefaultOsl) && (
                                <div className="relative aspect-16/9 w-full overflow-hidden bg-black/30">
                                  <img
                                    src={benefit.imageUrl || "/assets/markt-steenwijk.jpg"}
                                    alt={benefit.imageAlt || benefit.text}
                                    className="w-full h-full object-cover"
                                    onError={(e) => {
                                      if (isDefaultOsl) {
                                        (e.currentTarget as HTMLImageElement).src =
                                          "/assets/markt-steenwijk.jpg";
                                      } else {
                                        (e.currentTarget as HTMLImageElement).style.display =
                                          "none";
                                      }
                                    }}
                                  />
                                  <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent pointer-events-none" />
                                  <span className="absolute bottom-2 right-3 text-[11px] font-medium text-white/90 tabular-nums">
                                    {index + 1} / {benefits.length}
                                  </span>
                                </div>
                              )}
                              <div className="flex items-start gap-3 p-4">
                                <div className="shrink-0 mt-0.5 w-8 h-8 rounded-lg bg-accent/20 text-accent flex items-center justify-center">
                                  {renderLoginBenefitIcon(benefit.icon, "w-4 h-4")}
                                </div>
                                <p className="text-xs sm:text-sm text-white/95 font-medium leading-snug">
                                  {benefit.text}
                                </p>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {benefits.length > 1 && (
                        <div className="flex items-center justify-center gap-1.5 pt-0.5">
                          {benefits.map((benefit, idx) => (
                            <button
                              key={benefit.id || idx}
                              type="button"
                              onClick={() => setActiveSlide(idx)}
                              aria-label={`Ga naar voordeel ${idx + 1}`}
                              className={`h-1.5 rounded-full transition-all duration-300 cursor-pointer ${
                                idx === activeSlide
                                  ? "w-6 bg-accent"
                                  : "w-1.5 bg-white/30 hover:bg-white/55"
                              }`}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="space-y-2.5">
                    <h1 className="text-4xl xl:text-5xl font-display tracking-wide !text-white leading-[1.04] text-balance">
                      Sluit u vandaag aan
                    </h1>
                    <p className="text-sm text-white/80 leading-relaxed max-w-sm">
                      Word lid van {party.partyName} en denk, praat en beslis mee over de toekomst van {party.municipalityName}.
                    </p>
                  </div>

                  {/* Clean institutional highlights */}
                  <div className="space-y-4 pt-2 border-t border-white/15">
                    <div className="flex items-baseline justify-between gap-2 pt-2">
                      <span className="text-xs text-white/75">Jaarlijkse contributie</span>
                      <span className="text-2xl font-display tracking-wide !text-accent tabular-nums">
                        €{duesAmount.toFixed(2)} / jaar
                      </span>
                    </div>

                    <ul className="space-y-3 text-sm text-white/90">
                      <li className="flex items-start gap-2.5">
                        <CheckCircle2 className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                        <span>Direct toegang tot ledenportaal, dossiers en peilingen</span>
                      </li>
                      <li className="flex items-start gap-2.5">
                        <Users className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                        <span>Uitnodigingen voor ledenavonden en wijkbijeenkomsten</span>
                      </li>
                      <li className="flex items-start gap-2.5">
                        <ShieldCheck className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                        <span>Veilig afrekenen via iDEAL, Bancontact of bankoverboeking</span>
                      </li>
                    </ul>

                    {benefits.length > 0 && (
                      <div className="rounded-2xl border border-white/15 bg-black/20 p-4 text-xs text-white/85 leading-relaxed">
                        {benefits[activeSlide]?.text ||
                          loginSettings.footerText ||
                          `Samen bereiken we meer voor ${party.municipalityName}.`}
                      </div>
                    )}
                  </div>
                </>
              )}
            </motion.div>

            {/* Bottom smooth route switch CTA inside the brand panel */}
            <div className="relative z-10 pt-5 border-t border-white/15 space-y-3">
              <p className="text-xs text-white/75">
                {isLoginView
                  ? loginSettings.footerText || `Nog geen lid van ${party.partyName}?`
                  : `Heeft u al een account bij ${party.partyName}?`}
              </p>
              <button
                type="button"
                onClick={() => handleSwitchMode(isLoginView ? "register" : "login")}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-5 py-3 text-sm font-semibold text-accent-foreground shadow-sm hover:brightness-105 active:scale-[0.99] transition-all cursor-pointer"
              >
                {isLoginView ? (
                  <>
                    <span>{loginSettings.ctaButtonText || "Word lid (Registreren)"}</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                ) : (
                  <>
                    <ArrowLeft className="w-4 h-4" />
                    <span>Inloggen met bestaand account</span>
                  </>
                )}
              </button>
            </div>
          </aside>

          {/* FORM PANEL (Desktop Right for Login, Left for Register) */}
          <section
            className={`lg:col-span-7 flex flex-col justify-center bg-card p-6 sm:p-9 lg:px-12 lg:py-11 ${
              isLoginView ? "lg:order-2" : "lg:order-1"
            }`}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={displayedMode}
                initial={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : {
                        opacity: 0,
                        x: isLoginView ? 20 : -20,
                        y: 6,
                      }
                }
                animate={{
                  opacity: isTransitionCovering ? 0 : 1,
                  x: isTransitionCovering ? (isLoginView ? -16 : 16) : 0,
                  y: 0,
                }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0 }
                    : {
                        opacity: 0,
                        x: isLoginView ? -16 : 16,
                      }
                }
                transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
                className="w-full max-w-xl mx-auto"
              >
                {isLoginView ? (
                  <LoginFormPanel
                    embedded
                    onSwitchToRegister={() => handleSwitchMode("register")}
                  />
                ) : (
                  <RegisterFormPanel
                    embedded
                    onSwitchToLogin={() => handleSwitchMode("login")}
                    onDuesLoaded={setDuesAmount}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </section>
        </div>
      </div>
    </div>
  );
}
