import { useState, useEffect, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import {
  CheckCircle2,
  ArrowRight,
  Sparkles,
  KeyRound,
  Mail,
  Loader2,
  Clock,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { safeJson } from "@/lib/api";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import {
  LoginBenefitItem,
  LoginPageSettings,
  DEFAULT_LOGIN_BENEFITS,
  DEFAULT_LOGIN_SETTINGS,
} from "@/data/loginBenefits";
import { renderLoginBenefitIcon } from "@/components/admin/LoginBenefitsManager";
import { AntiSpamCaptcha, AntiSpamHoneypot } from "@/components/AntiSpamCaptcha";

const loginSchema = z.object({
  username: z.string().min(1, "Gebruikersnaam of e-mailadres is verplicht"),
  password: z.string().min(1, "Wachtwoord is verplicht"),
  rememberMe: z.boolean().default(true),
});

type LoginFormValues = z.infer<typeof loginSchema>;

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login, isAuthenticated, loading } = useAuth();
  const { settings: party, isDefaultOsl } = usePartySettings();
  const [isLoading, setIsLoading] = useState(false);
  const [pendingApprovalNotice, setPendingApprovalNotice] = useState<string | null>(null);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<{
    challengeToken: string;
    accountLabel: string;
    username: string;
    rememberMe: boolean;
  } | null>(null);
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [verifyingTwoFactor, setVerifyingTwoFactor] = useState(false);
  const redirectUrl = searchParams.get("redirect");

  // Dynamic benefits carousel state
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

  // Auto-scrolling carousel effect
  useEffect(() => {
    if (isPaused || !loginSettings.autoPlay || benefits.length <= 1) return;
    const interval = Math.max(2000, Number(loginSettings.autoPlayIntervalMs) || 5000);
    const timer = setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % benefits.length);
    }, interval);
    return () => clearInterval(timer);
  }, [isPaused, loginSettings.autoPlay, loginSettings.autoPlayIntervalMs, benefits.length]);

  // Auto-redirect if already logged in
  useEffect(() => {
    if (!loading && isAuthenticated) {
      navigate(redirectUrl || "/dashboard", { replace: true });
    }
  }, [isAuthenticated, loading, navigate, redirectUrl]);

  // Forgot password state
  const [forgotOpen, setForgotOpen] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [isSendingForgot, setIsSendingForgot] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);
  const [previewResetUrl, setPreviewResetUrl] = useState<string | null>(null);

  // Anti-spam states (login & forgot password)
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [honeypot, setHoneypot] = useState("");
  const formStartedAtRef = useRef(Date.now());

  const [forgotCaptchaToken, setForgotCaptchaToken] = useState<string | null>(null);
  const [forgotCaptchaResetKey, setForgotCaptchaResetKey] = useState(0);
  const [forgotHoneypot, setForgotHoneypot] = useState("");
  const forgotStartedAtRef = useRef(Date.now());

  const savedUsername =
    typeof window !== "undefined" ? localStorage.getItem("saved_username") || "" : "";
  const savedRemember =
    typeof window !== "undefined"
      ? localStorage.getItem("auth_remember") !== "false"
      : true;

  const form = useForm<LoginFormValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      username: savedUsername,
      password: "",
      rememberMe: savedRemember,
    },
  });

  async function onSubmit(data: LoginFormValues) {
    if (!captchaToken) {
      toast.error("Bevestig eerst de beveiligingscontrole ('Ik ben geen robot').");
      return;
    }

    setIsLoading(true);
    setPendingApprovalNotice(null);
    try {
      const response = await fetch("/api/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...data,
          captchaToken,
          website: honeypot,
          formStartedAt: formStartedAtRef.current,
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        setCaptchaResetKey((k) => k + 1);
        if (response.status === 403 && (result.pendingApproval || result.error?.toLowerCase().includes("in afwachting van goedkeuring"))) {
          const msg = result.error || "in afwachting van goedkeuring. De beheerder is op de hoogte.";
          setPendingApprovalNotice(msg);
          toast.info(msg);
          return;
        }
        throw new Error(result.error || "Inloggen mislukt");
      }

      if (result.requiresTwoFactor && result.challengeToken) {
        setTwoFactorChallenge({
          challengeToken: result.challengeToken,
          accountLabel: result.accountLabel || data.username.trim(),
          username: data.username.trim(),
          rememberMe: data.rememberMe,
        });
        setTwoFactorCode("");
        setUseRecoveryCode(false);
        toast.info("Tweestapsverificatie vereist", {
          description: "Voer de 6-cijferige code uit Google Authenticator in.",
        });
        return;
      }

      login(result.user, result.token, data.rememberMe);

      if (data.rememberMe) {
        localStorage.setItem("saved_username", data.username.trim());
      } else {
        localStorage.removeItem("saved_username");
      }

      toast.success("Succesvol ingelogd", {
        description: `Welkom terug, ${result.user.name || result.user.fullName || result.user.username}!`,
      });
      navigate(redirectUrl || "/dashboard");
    } catch (err) {
      const error = err as Error;
      setCaptchaResetKey((k) => k + 1);
      toast.error("Fout bij inloggen", {
        description: error.message || "Er is een onbekende fout opgetreden",
      });
    } finally {
      setIsLoading(false);
    }
  }

  async function handleVerifyTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    if (!twoFactorChallenge) return;
    const cleaned = twoFactorCode.trim();
    if (!cleaned) {
      toast.error(
        useRecoveryCode
          ? "Voer een eenmalige herstelcode in."
          : "Voer de 6-cijferige code uit Google Authenticator in."
      );
      return;
    }

    setVerifyingTwoFactor(true);
    try {
      const response = await fetch("/api/login/verify-2fa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challengeToken: twoFactorChallenge.challengeToken,
          code: cleaned,
        }),
      });
      const result = await safeJson(response, {});

      if (!response.ok) {
        if (result.code === "CHALLENGE_EXPIRED" || result.code === "ACCOUNT_LOCKED") {
          setTwoFactorChallenge(null);
          setTwoFactorCode("");
          setCaptchaResetKey((k) => k + 1);
        }
        throw new Error(result.error || "Ongeldige verificatiecode");
      }

      login(result.user, result.token, twoFactorChallenge.rememberMe);

      if (twoFactorChallenge.rememberMe) {
        localStorage.setItem("saved_username", twoFactorChallenge.username);
      } else {
        localStorage.removeItem("saved_username");
      }

      if (result.usedRecoveryCode) {
        toast.warning("Ingelogd met eenmalige herstelcode", {
          description: `U heeft nog ${result.recoveryCodesRemaining ?? 0} herstelcodes over. Maak tijdig nieuwe codes aan in uw profiel.`,
        });
      } else {
        toast.success("Succesvol ingelogd", {
          description: `Welkom terug, ${result.user.fullName || result.user.name || result.user.username}!`,
        });
      }
      navigate(redirectUrl || "/dashboard");
    } catch (err) {
      const error = err as Error;
      toast.error("Verificatie mislukt", {
        description: error.message || "Controleer de code in Google Authenticator.",
      });
    } finally {
      setVerifyingTwoFactor(false);
    }
  }

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forgotEmail.trim()) {
      toast.error("Vul uw e-mailadres in");
      return;
    }
    if (!forgotCaptchaToken) {
      toast.error("Bevestig eerst de beveiligingscontrole ('Ik ben geen robot').");
      return;
    }

    setIsSendingForgot(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: forgotEmail.trim(),
          captchaToken: forgotCaptchaToken,
          website: forgotHoneypot,
          formStartedAt: forgotStartedAtRef.current,
        }),
      });
      const data = await safeJson(res, {});

      if (!res.ok) {
        setForgotCaptchaResetKey((k) => k + 1);
        throw new Error(data.error || "Kon herstellink niet verzenden");
      }

      setForgotSent(true);
      if (data.previewResetUrl) {
        setPreviewResetUrl(data.previewResetUrl);
      }
      toast.success("Herstellink verzonden!", {
        description: data.message,
      });
    } catch (err: unknown) {
      const error = err as Error;
      setForgotCaptchaResetKey((k) => k + 1);
      toast.error(error.message || "Er is een fout opgetreden");
    } finally {
      setIsSendingForgot(false);
    }
  };

  return (
    <div className="container max-w-5xl mx-auto py-12 md:py-20 px-4">
      <div className="text-center mb-10 md:mb-12">
        <h1 className="text-3xl md:text-5xl font-display mb-3">
          Inloggen Ledenportaal
        </h1>
        <p className="text-foreground/80 max-w-lg mx-auto text-base">
          Welkom terug bij {party.partyName}. Log in met uw account om toegang te krijgen tot uw persoonlijke omgeving.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Inloggen Formulier Card */}
        <div className="lg:col-span-6 bg-card p-6 sm:p-8 rounded-xl shadow-lg border border-accent/20">
          <h2 className="text-xl font-display mb-1 text-foreground">Account inloggen</h2>
          <p className="text-xs text-foreground/70 mb-4">
            Vul uw gebruikersnaam of e-mailadres en wachtwoord in om verder te gaan.
          </p>

          {/* Pending Approval Notice Banner */}
          {pendingApprovalNotice && (
            <div className="mb-6 p-4 rounded-xl bg-amber-500/15 border-2 border-amber-500/40 text-amber-950 dark:text-amber-100 flex items-start gap-3.5 shadow-sm animate-in fade-in slide-in-from-top-2">
              <Clock className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold text-sm text-foreground">
                  {pendingApprovalNotice}
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  Uw registratie is in behandeling. Een beheerder dient uw account eerst te accepteren.
                </p>
              </div>
            </div>
          )}

          {redirectUrl && (
            <div className="mb-5 p-3 rounded-lg bg-accent/10 border border-accent/30 text-xs text-foreground flex items-center gap-2.5">
              <Sparkles className="w-4 h-4 text-accent shrink-0" />
              <span>Log in met uw account om direct door te gaan naar uw sollicitatie of aanmelding.</span>
            </div>
          )}

          {twoFactorChallenge ? (
            <form onSubmit={handleVerifyTwoFactor} className="space-y-5">
              <div className="p-4 rounded-xl bg-accent/10 border border-accent/30 flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-accent shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-foreground">
                    Tweestapsverificatie met Google Authenticator
                  </p>
                  <p className="text-muted-foreground leading-relaxed">
                    Account: <strong className="text-foreground">{twoFactorChallenge.accountLabel}</strong>.{" "}
                    {useRecoveryCode
                      ? "Voer één van uw opgeslagen eenmalige herstelcodes in."
                      : "Open Google Authenticator op uw telefoon en voer de actuele 6-cijferige code in."}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="login-two-factor-code"
                  className="text-sm font-medium text-foreground flex items-center gap-1.5"
                >
                  <Smartphone className="w-4 h-4 text-accent" />
                  {useRecoveryCode ? "Eenmalige herstelcode" : "6-cijferige authenticatiecode"}
                </label>
                <Input
                  id="login-two-factor-code"
                  type="text"
                  inputMode={useRecoveryCode ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={useRecoveryCode ? 12 : 6}
                  placeholder={useRecoveryCode ? "ABCD-EFGH" : "000000"}
                  value={twoFactorCode}
                  onChange={(e) =>
                    setTwoFactorCode(
                      useRecoveryCode
                        ? e.target.value.toUpperCase().slice(0, 12)
                        : e.target.value.replace(/\D/g, "").slice(0, 6)
                    )
                  }
                  className="text-center font-mono text-xl tracking-[0.35em] h-12"
                  required
                />
              </div>

              <Button
                type="submit"
                className="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold h-11"
                disabled={verifyingTwoFactor || (!useRecoveryCode && twoFactorCode.length !== 6)}
              >
                {verifyingTwoFactor ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Code controleren...
                  </>
                ) : (
                  "Verifiëren & inloggen"
                )}
              </Button>

              <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecoveryCode((prev) => !prev);
                    setTwoFactorCode("");
                  }}
                  className="text-accent hover:underline font-medium"
                >
                  {useRecoveryCode
                    ? "Gebruik Google Authenticator code"
                    : "Geen telefoon bij de hand? Gebruik herstelcode"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTwoFactorChallenge(null);
                    setTwoFactorCode("");
                    setCaptchaResetKey((k) => k + 1);
                  }}
                  className="text-muted-foreground hover:text-foreground hover:underline"
                >
                  Terug
                </button>
              </div>
            </form>
          ) : (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
                <FormField
                  control={form.control}
                  name="username"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Gebruikersnaam of e-mailadres</FormLabel>
                      <FormControl>
                        <Input placeholder="Gebruikersnaam of e-mailadres" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center justify-between">
                        <FormLabel>Wachtwoord</FormLabel>
                        <button
                          type="button"
                          onClick={() => setForgotOpen(true)}
                          className="text-xs text-accent hover:underline focus:outline-none font-medium"
                        >
                          Wachtwoord vergeten?
                        </button>
                      </div>
                      <FormControl>
                        <Input type="password" placeholder="Uw wachtwoord" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="rememberMe"
                  render={({ field }) => (
                    <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-lg border border-accent/20 bg-accent/5 p-3.5 shadow-sm transition-colors hover:bg-accent/10">
                      <FormControl>
                        <Checkbox
                          checked={field.value}
                          onCheckedChange={field.onChange}
                          id="remember-me-checkbox"
                          className="mt-0.5"
                        />
                      </FormControl>
                      <div className="space-y-1 leading-none select-none">
                        <label
                          htmlFor="remember-me-checkbox"
                          className="text-sm font-medium text-foreground cursor-pointer"
                        >
                          Onthoud mij op dit apparaat
                        </label>
                        <p className="text-xs text-foreground/70">
                          Automatisch ingelogd blijven in de PWA app en browser.
                        </p>
                      </div>
                    </FormItem>
                  )}
                />

                <AntiSpamHoneypot value={honeypot} onChange={setHoneypot} />
                <AntiSpamCaptcha onTokenChange={setCaptchaToken} resetKey={captchaResetKey} />

                <Button
                  type="submit"
                  className="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold h-11"
                  disabled={isLoading}
                >
                  {isLoading ? "Bezig met inloggen..." : "Inloggen"}
                </Button>
              </form>
            </Form>
          )}

          <div className="mt-8 pt-6 border-t border-accent/20 text-center">
            <p className="text-sm text-foreground/80 mb-3">Nog geen account?</p>
            <Link to={redirectUrl ? `/registreren?redirect=${encodeURIComponent(redirectUrl)}` : "/registreren"}>
              <Button
                variant="outline"
                className="w-full border-accent text-accent hover:bg-accent hover:text-accent-foreground font-medium"
              >
                Word lid (Registreren)
              </Button>
            </Link>
          </div>
        </div>

        {/* Rechterkolom: Voordelen als lid (Automatisch scrollend carrousel) */}
        <div
          className="lg:col-span-6 bg-accent/5 border border-accent/30 rounded-xl p-6 sm:p-8 shadow-sm relative overflow-hidden flex flex-col justify-between h-full"
          onMouseEnter={() => setIsPaused(true)}
          onMouseLeave={() => setIsPaused(false)}
        >
          <div>
            <div className="flex items-center justify-between gap-2.5 mb-3">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-accent/15 text-accent">
                  <CheckCircle2 className="w-5 h-5 text-accent" />
                </span>
                <h2 className="text-xl md:text-2xl font-display text-foreground">
                  {loginSettings.sectionTitle || "Voordelen als lid"}
                </h2>
              </div>

              {benefits.length > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      setActiveSlide((prev) => (prev - 1 + benefits.length) % benefits.length)
                    }
                    className="w-7 h-7 rounded-lg border border-accent/25 bg-background/60 hover:bg-accent/15 text-foreground/80 hover:text-accent flex items-center justify-center transition-colors cursor-pointer"
                    aria-label="Vorig voordeel"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveSlide((prev) => (prev + 1) % benefits.length)}
                    className="w-7 h-7 rounded-lg border border-accent/25 bg-background/60 hover:bg-accent/15 text-foreground/80 hover:text-accent flex items-center justify-center transition-colors cursor-pointer"
                    aria-label="Volgend voordeel"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            <p className="text-sm text-foreground/80 mb-5 leading-relaxed">
              {loginSettings.sectionSubtitle ||
                `Als lid van ${party.partyName} staat u dicht bij de lokale politiek van ${party.municipalityName} en bouwt u actief mee aan een betrokken en sterke gemeenschap.`}
            </p>

            {/* Automatisch scrollend carrousel van voordelen */}
            {benefits.length > 0 && (
              <div className="space-y-3">
                <div className="relative overflow-hidden rounded-xl">
                  <div
                    className="flex transition-transform duration-500 ease-out"
                    style={{ transform: `translateX(-${activeSlide * 100}%)` }}
                  >
                    {benefits.map((benefit, index) => (
                      <div key={benefit.id || index} className="w-full shrink-0 space-y-3">
                        {/* Gekoppelde afbeelding BOVEN het balkje */}
                        {(benefit.imageUrl || isDefaultOsl) && (
                          <div className="relative aspect-16/10 w-full rounded-xl overflow-hidden border border-accent/25 bg-muted shadow-sm">
                            <img
                              src={benefit.imageUrl || "/assets/markt-steenwijk.jpg"}
                              alt={benefit.imageAlt || benefit.text}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                if (isDefaultOsl) {
                                  (e.currentTarget as HTMLImageElement).src = "/assets/markt-steenwijk.jpg";
                                } else {
                                  (e.currentTarget as HTMLImageElement).style.display = "none";
                                }
                              }}
                            />
                            <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-transparent pointer-events-none" />
                            <span className="absolute top-3 right-3 px-2.5 py-0.5 rounded-full bg-black/60 backdrop-blur-xs text-white text-[11px] font-semibold">
                              {index + 1} / {benefits.length}
                            </span>
                          </div>
                        )}

                        {/* Het balkje met geselecteerd icoon en aanpasbare tekst onder de afbeelding */}
                        <div className="flex items-start gap-3.5 p-3.5 rounded-xl bg-background/80 border border-accent/25 backdrop-blur-sm shadow-xs transition-colors">
                          <div className="shrink-0 mt-0.5 w-8 h-8 rounded-lg bg-accent/15 flex items-center justify-center text-accent">
                            {renderLoginBenefitIcon(benefit.icon, "w-4 h-4")}
                          </div>
                          <span className="text-sm text-foreground/95 font-medium leading-snug">
                            {benefit.text}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Carrousel indicator-dots & snelle selectie */}
                {benefits.length > 1 && (
                  <div className="flex items-center justify-center gap-2 pt-1">
                    {benefits.map((benefit, idx) => (
                      <button
                        key={benefit.id || idx}
                        type="button"
                        onClick={() => setActiveSlide(idx)}
                        aria-label={`Ga naar voordeel ${idx + 1}`}
                        className={`h-2 rounded-full transition-all duration-300 cursor-pointer ${
                          idx === activeSlide
                            ? "w-7 bg-accent"
                            : "w-2 bg-accent/30 hover:bg-accent/50"
                        }`}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="mt-6 pt-5 border-t border-accent/20">
            <p className="text-xs text-foreground/70 mb-3">
              {loginSettings.footerText || "Samen bereiken we meer voor Steenwijk en alle kernen."}
            </p>
            <Link
              to={
                redirectUrl
                  ? `/registreren?redirect=${encodeURIComponent(redirectUrl)}`
                  : "/registreren"
              }
            >
              <Button className="w-full bg-accent text-accent-foreground hover:bg-accent/90 font-semibold flex items-center justify-center gap-2">
                <span>{loginSettings.ctaButtonText || "Sluit u vandaag nog aan"}</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </Link>
          </div>
        </div>
      </div>

      {/* DIALOG: WACHTWOORD VERGETEN */}
      <Dialog
        open={forgotOpen}
        onOpenChange={(open) => {
          setForgotOpen(open);
          if (open) {
            forgotStartedAtRef.current = Date.now();
          } else {
            setTimeout(() => {
              setForgotSent(false);
              setForgotEmail("");
              setForgotHoneypot("");
              setForgotCaptchaResetKey((k) => k + 1);
              setPreviewResetUrl(null);
            }, 300);
          }
        }}
      >
        <DialogContent className="max-w-md p-6">
          <DialogHeader>
            <div className="w-12 h-12 rounded-2xl bg-accent/10 text-accent flex items-center justify-center mb-2 ring-8 ring-accent/5">
              <KeyRound className="w-6 h-6" />
            </div>
            <DialogTitle className="text-xl font-display font-bold text-foreground">
              Wachtwoord vergeten
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground pt-1">
              Voer het e-mailadres van uw ledenaccount in. Wij sturen u direct een veilige herstellink om een nieuw wachtwoord in te stellen.
            </DialogDescription>
          </DialogHeader>

          {forgotSent ? (
            <div className="space-y-4 py-3">
              <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div className="space-y-1 leading-relaxed">
                  <div className="font-semibold text-emerald-800 dark:text-emerald-300">E-mail verstuurd</div>
                  <p>
                    Als het e-mailadres <strong>{forgotEmail}</strong> bij ons bekend is, heeft u een e-mail ontvangen met instructies en een link om uw wachtwoord opnieuw in te stellen.
                  </p>
                </div>
              </div>

              {previewResetUrl && (
                <div className="p-3 bg-secondary/50 rounded-lg border border-border text-xs space-y-1.5">
                  <span className="font-semibold text-foreground block">Testlink voor deze sessie:</span>
                  <a href={previewResetUrl} className="text-accent hover:underline break-all block text-[11px]">
                    {previewResetUrl}
                  </a>
                </div>
              )}

              <Button
                type="button"
                variant="outline"
                onClick={() => setForgotOpen(false)}
                className="w-full text-xs h-10 mt-2"
              >
                Sluiten en terug naar inloggen
              </Button>
            </div>
          ) : (
            <form onSubmit={handleForgotPassword} className="space-y-4 py-2">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold uppercase tracking-wider block text-foreground">
                  E-mailadres
                </label>
                <div className="relative">
                  <Input
                    type="email"
                    placeholder="uw-naam@voorbeeld.nl"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    required
                    className="pl-9"
                    autoFocus
                  />
                  <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                </div>
              </div>

              <AntiSpamHoneypot value={forgotHoneypot} onChange={setForgotHoneypot} />
              <AntiSpamCaptcha onTokenChange={setForgotCaptchaToken} resetKey={forgotCaptchaResetKey} />

              <Button type="submit" disabled={isSendingForgot} className="w-full h-11 text-sm font-semibold">
                {isSendingForgot ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" /> Versturen...</> : "Verstuur herstellink"}
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
