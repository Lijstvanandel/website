import { useState, useEffect, useRef } from "react";
import { useNavigate, useSearchParams, Link } from "react-router-dom";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import {
  CheckCircle2,
  AlertCircle,
  CreditCard,
  ShieldCheck,
  Loader2,
  ExternalLink,
  Eye,
  EyeOff,
  Check,
  Shield,
  HelpCircle,
  Banknote,
  Clock,
  UserPlus,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { usePartySettings } from "@/context/PartySettingsContext";
import { safeJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { MembershipHelpModal } from "@/components/MembershipHelpModal";
import { AntiSpamCaptcha, AntiSpamHoneypot } from "@/components/AntiSpamCaptcha";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";

const registerSchema = z
  .object({
    salutation: z.string().min(1, "Aanhef is verplicht"),
    fullName: z.string().min(2, "Naam is verplicht"),
    email: z.string().email("Ongeldig e-mailadres").min(5, "E-mailadres is verplicht"),
    address: z.string().optional().or(z.literal("")),
    city: z.string().optional().or(z.literal("")),
    username: z.string().min(3, "Gebruikersnaam moet minimaal 3 tekens zijn"),
    password: z.string().min(12, "Wachtwoord moet minimaal 12 tekens zijn"),
    confirmPassword: z.string().min(1, "Wachtwoord herhalen is verplicht"),
    remarks: z.string().optional(),
    directDebit: z.boolean().default(false),
    newsletterSubscribed: z.boolean().default(true),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "De wachtwoorden komen niet overeen",
    path: ["confirmPassword"],
  });

type RegisterFormValues = z.infer<typeof registerSchema>;

interface MembershipConfig {
  enabled: boolean;
  amount: number;
  currency: string;
  interval: string;
  productName: string;
  description: string;
  requirePaymentAtRegistration: boolean;
  isStripeConfigured: boolean;
  bankIban?: string;
  bankAccountName?: string;
  manualPaymentAmount?: number;
  popupEnabled?: boolean;
  popupDelaySeconds?: number;
  popupTitle?: string;
  popupText?: string;
}

function calculatePasswordStrength(pwd: string) {
  const checks = {
    length: pwd.length >= 12,
    hasUpper: /[A-Z]/.test(pwd),
    hasLower: /[a-z]/.test(pwd),
    hasNumber: /[0-9]/.test(pwd),
    hasSpecial: /[^A-Za-z0-9]/.test(pwd),
  };

  let score = 0;
  if (pwd.length >= 8) score += 1;
  if (checks.length) score += 1;
  if (checks.hasUpper && checks.hasLower) score += 1;
  if (checks.hasNumber) score += 1;
  if (checks.hasSpecial) score += 1;

  if (!pwd) {
    return {
      score: 0,
      label: "",
      color: "bg-muted",
      textColor: "text-muted-foreground",
      barCount: 0,
      checks,
    };
  }
  if (score <= 1) {
    return {
      score: 1,
      label: "Zwak",
      color: "bg-rose-500",
      textColor: "text-rose-600 dark:text-rose-400",
      barCount: 1,
      checks,
    };
  }
  if (score === 2) {
    return {
      score: 2,
      label: "Matig",
      color: "bg-amber-500",
      textColor: "text-amber-600 dark:text-amber-400",
      barCount: 2,
      checks,
    };
  }
  if (score === 3) {
    return {
      score: 3,
      label: "Voldoende",
      color: "bg-yellow-500",
      textColor: "text-yellow-600 dark:text-yellow-400",
      barCount: 3,
      checks,
    };
  }
  if (score === 4) {
    return {
      score: 4,
      label: "Sterk",
      color: "bg-emerald-500",
      textColor: "text-emerald-600 dark:text-emerald-400",
      barCount: 4,
      checks,
    };
  }
  return {
    score: 5,
    label: "Zeer sterk",
    color: "bg-emerald-600",
    textColor: "text-emerald-700 dark:text-emerald-300",
    barCount: 4,
    checks,
  };
}

export interface RegisterFormPanelProps {
  onSwitchToLogin?: () => void;
  embedded?: boolean;
  onDuesLoaded?: (amount: number) => void;
}

export function RegisterFormPanel({
  onSwitchToLogin,
  embedded = false,
  onDuesLoaded,
}: RegisterFormPanelProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login } = useAuth();
  const { settings: party } = usePartySettings();

  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [membershipConfig, setMembershipConfig] = useState<MembershipConfig | null>(null);
  const [registeredPaymentInfo, setRegisteredPaymentInfo] = useState<{ checkoutUrl: string; sessionId?: string } | null>(null);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [isPendingApproval, setIsPendingApproval] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [honeypot, setHoneypot] = useState("");
  const formStartedAtRef = useRef(Date.now());

  // Verification states when returning from Stripe Checkout
  const isPaymentSuccess = searchParams.get("payment_success") === "true";
  const isPaymentCancelled = searchParams.get("payment_cancelled") === "true";
  const sessionId = searchParams.get("session_id");

  const [isVerifying, setIsVerifying] = useState(false);
  const [verificationSuccess, setVerificationSuccess] = useState(false);
  const [verificationError, setVerificationError] = useState<string | null>(null);

  const redirectUrl = searchParams.get("redirect");

  // Load membership configuration
  useEffect(() => {
    fetch("/api/membership/config")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data) {
          setMembershipConfig(data);
          if (typeof data.amount === "number") onDuesLoaded?.(data.amount);
        }
      })
      .catch(() => {
        // Fallback default
        setMembershipConfig({
          enabled: true,
          amount: 12.0,
          currency: "eur",
          interval: "year",
          productName: `Lidmaatschap ${party.partyName} (1 jaar)`,
          description: "Jaarlijkse contributie voor partijleden",
          requirePaymentAtRegistration: true,
          isStripeConfigured: false,
          bankIban: party.donationIban || "",
          bankAccountName: party.donationAccountHolder || party.partyName,
          manualPaymentAmount: 25.0,
          popupEnabled: true,
          popupDelaySeconds: 90,
          popupTitle: "Lukt het lid worden niet?",
          popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op.",
        });
        onDuesLoaded?.(12.0);
      });
  }, []);

  // Zonder rekeningnummer valt er niets over te maken: verberg dan de hulp met bankgegevens
  const hasBankIban = Boolean(membershipConfig?.bankIban);

  // Pop-up na 1,5 minuut (90 seconden) als de bezoeker op de Word Lid pagina is
  useEffect(() => {
    if (isPaymentSuccess || verificationSuccess || registeredPaymentInfo) {
      return;
    }

    const isEnabled = membershipConfig?.popupEnabled !== false;
    if (!isEnabled || !hasBankIban) return;

    const delaySeconds =
      membershipConfig?.popupDelaySeconds !== undefined ? membershipConfig.popupDelaySeconds : 90;

    // Check of de gebruiker deze sessie de pop-up al handmatig heeft weggeklikt
    const hasDismissed = sessionStorage.getItem("membership_help_popup_dismissed") === "true";
    if (hasDismissed) return;

    const timer = setTimeout(() => {
      setShowHelpModal(true);
    }, delaySeconds * 1000);

    return () => clearTimeout(timer);
  }, [isPaymentSuccess, verificationSuccess, registeredPaymentInfo, membershipConfig, hasBankIban]);

  // Handle return from Stripe Checkout
  useEffect(() => {
    if (isPaymentSuccess && sessionId) {
      setIsVerifying(true);
      fetch(`/api/checkout/verify-session?sessionId=${encodeURIComponent(sessionId)}`)
        .then((res) => (res.ok ? safeJson(res, { success: false }) : { success: false }))
        .then((data) => {
          if (data && data.success && data.user && data.token) {
            setVerificationSuccess(true);
            login(data.user, data.token);
            toast.success("Welkom als lid!", {
              description: "Uw contributie is succesvol ontvangen en uw account is geactiveerd.",
            });
          } else {
            setVerificationError(data?.error || "Kon de betaling niet verifiëren.");
          }
        })
        .catch((err) => {
          setVerificationError(err.message || "Netwerkfout bij verifiëren van de sessie.");
        })
        .finally(() => {
          setIsVerifying(false);
        });
    }
  }, [isPaymentSuccess, sessionId, login]);

  const form = useForm<RegisterFormValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: {
      salutation: "",
      fullName: "",
      email: "",
      address: "",
      city: "",
      username: "",
      password: "",
      confirmPassword: "",
      remarks: "",
      directDebit: false,
      newsletterSubscribed: true,
    },
  });

  const watchedPassword = form.watch("password") || "";
  const watchedConfirmPassword = form.watch("confirmPassword") || "";
  const passwordStrength = calculatePasswordStrength(watchedPassword);

  async function onSubmit(data: RegisterFormValues) {
    if (!captchaToken) {
      toast.error("Bevestig eerst de beveiligingscontrole ('Ik ben geen robot').");
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch("/api/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...data,
          municipality: "steenwijkerland",
          captchaToken,
          website: honeypot,
          formStartedAt: formStartedAtRef.current,
        }),
      });

      const result = await safeJson(response, {});

      if (!response.ok) {
        setCaptchaResetKey((k) => k + 1);
        throw new Error(result.error || "Registratie mislukt");
      }

      if (result.pendingApproval) {
        setIsPendingApproval(true);
        toast.info("In afwachting van goedkeuring", {
          description: "De beheerder is op de hoogte.",
        });
        return;
      }

      if (result.checkoutUrl) {
        setRegisteredPaymentInfo({
          checkoutUrl: result.checkoutUrl,
          sessionId: result.sessionId,
        });

        const isInIframe = typeof window !== "undefined" && window.self !== window.top;
        const opened = window.open(result.checkoutUrl, "_blank", "noopener,noreferrer");

        if (!isInIframe && !opened) {
          if (result.checkoutUrl.startsWith("http")) {
            window.location.href = result.checkoutUrl;
          } else {
            navigate(result.checkoutUrl);
          }
        }
        return;
      }

      toast.success("Registratie succesvol!", {
        description: "U kunt nu inloggen met uw nieuwe account.",
      });
      navigate(redirectUrl ? `/login?redirect=${encodeURIComponent(redirectUrl)}` : "/login");
    } catch (error: unknown) {
      const err = error as Error;
      setCaptchaResetKey((k) => k + 1);
      toast.error("Fout bij registratie", {
        description: err.message,
      });
    } finally {
      setIsLoading(false);
    }
  }

  // View when portal user registered and is waiting for key-user / admin approval
  if (isPendingApproval) {
    return (
      <div className={embedded ? "w-full py-4" : "container max-w-xl mx-auto py-16 px-4"}>
        <div className={embedded ? "text-center space-y-6" : "bg-card p-8 rounded-xl shadow-lg border border-border text-center space-y-6"}>
          <div className="w-16 h-16 bg-amber-500/15 text-amber-600 dark:text-amber-400 rounded-2xl flex items-center justify-center mx-auto ring-8 ring-amber-500/5">
            <Clock className="w-8 h-8" />
          </div>

          <div>
            <h2 className="text-2xl font-display font-bold text-foreground">
              In afwachting van goedkeuring
            </h2>
            <p className="text-base font-semibold text-amber-600 dark:text-amber-400 mt-2">
              De beheerder is op de hoogte.
            </p>
            <p className="text-muted-foreground text-sm mt-3 max-w-md mx-auto leading-relaxed">
              Uw aanmelding voor het fractieportaal ({party.municipalityName}) is succesvol ingediend. Omdat dit portaal exclusief voor fracties is, dient een beheerder uw account eerst te accepteren. Zodra dit is gebeurd, kunt u direct inloggen.
            </p>
          </div>

          <div className="bg-muted/40 border border-border/80 rounded-lg p-4 text-xs text-muted-foreground text-left space-y-1">
            <div className="font-semibold text-foreground flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-primary" />
              Kosteloos account voor fracties
            </div>
            <p>
              Voor het fractieportaal geldt geen contributie of betalingsverplichting. Na verificatie door de fractiebeheerder of key-user heeft u direct toegang tot alle besloten dossiers.
            </p>
          </div>

          <div className="pt-2">
            {onSwitchToLogin ? (
              <Button onClick={onSwitchToLogin} className="w-full sm:w-auto px-6 font-semibold">
                Naar inloggen
              </Button>
            ) : (
              <Link to="/login">
                <Button className="w-full sm:w-auto px-6 font-semibold">
                  Naar inloggen
                </Button>
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  // View when user registered and is prompted to complete Stripe Checkout
  if (registeredPaymentInfo) {
    return (
      <div className={embedded ? "w-full py-4" : "container max-w-xl mx-auto py-16 px-4"}>
        <div className={embedded ? "text-center space-y-6" : "bg-card p-8 rounded-xl shadow-lg border border-border text-center space-y-6"}>
          <div className="w-16 h-16 bg-primary/10 text-primary rounded-2xl flex items-center justify-center mx-auto ring-8 ring-primary/5">
            <CreditCard className="w-8 h-8" />
          </div>

          <div>
            <h2 className="text-2xl font-display font-bold text-foreground">
              Account gereed &mdash; Rond uw contributie af
            </h2>
            <p className="text-muted-foreground text-sm mt-2 max-w-md mx-auto">
              Uw account is succesvol aangemaakt! Voldoe de jaarlijkse lidmaatschapscontributie van €
              {membershipConfig ? membershipConfig.amount.toFixed(2) : "12,00"} om uw lidmaatschap direct te activeren.
            </p>
          </div>

          <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-4 text-xs text-left text-amber-900 dark:text-amber-200 space-y-1">
            <div className="font-semibold flex items-center gap-1.5 text-amber-800 dark:text-amber-300">
              <ShieldCheck className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              Veilig afrekenen via Stripe (nieuw venster)
            </div>
            <p className="leading-relaxed">
              Om clickjacking en phishing te voorkomen, staat Stripe geen betaling toe binnen ingesloten voorvertoningen of iframes. Daarom opent Stripe veilig in een nieuw tabblad.
            </p>
          </div>

          <div className="space-y-3 pt-2">
            <a
              href={registeredPaymentInfo.checkoutUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full flex items-center justify-center gap-2 py-3.5 px-6 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm shadow transition-colors"
            >
              <span>Naar officiële Stripe betaalpagina</span>
              <ExternalLink className="w-4 h-4" />
            </a>

            <Button
              variant="outline"
              onClick={() => (onSwitchToLogin ? onSwitchToLogin() : navigate("/login"))}
              className="w-full text-xs h-10"
            >
              Naar inlogpagina (u kunt later altijd betalen via het dashboard)
            </Button>
          </div>
        </div>
      </div>
    );
  }

  // View when returning from Stripe verification
  if (isPaymentSuccess) {
    return (
      <div className={embedded ? "w-full py-4" : "container max-w-xl mx-auto py-16 px-4"}>
        <div className={embedded ? "text-center" : "bg-card p-8 rounded-xl shadow-lg border border-border text-center"}>
          {isVerifying ? (
            <div className="py-12 space-y-4">
              <Loader2 className="w-12 h-12 animate-spin text-primary mx-auto" />
              <h2 className="text-2xl font-bold font-display">Betaling verifiëren...</h2>
              <p className="text-muted-foreground text-sm">
                Een ogenblik geduld alstublieft, we bevestigen uw lidmaatschapsbetaling via Stripe.
              </p>
            </div>
          ) : verificationSuccess ? (
            <div className="py-8 space-y-6">
              <div className="w-16 h-16 bg-emerald-500/10 text-emerald-600 rounded-full flex items-center justify-center mx-auto ring-8 ring-emerald-500/5">
                <CheckCircle2 className="w-10 h-10" />
              </div>
              <div>
                <h2 className="text-3xl font-display font-bold text-foreground">Hartelijk welkom als lid!</h2>
                <p className="text-muted-foreground mt-2 max-w-md mx-auto">
                  Uw lidmaatschapscontributie van €
                  {membershipConfig ? membershipConfig.amount.toFixed(2) : "12.00"} voor {party.partyName} is succesvol voldaan.
                </p>
              </div>

              <div className="bg-secondary/60 p-4 rounded-lg text-sm text-left border border-border/80 space-y-2">
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  Factuurstatus: Voldaan (1 jaar actief)
                </div>
                <p className="text-xs text-muted-foreground">
                  U heeft nu volledige toegang tot het ledenportaal, fractiestukken en partij-activiteiten.
                </p>
              </div>

              <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
                <Button
                  onClick={() => navigate("/dashboard")}
                  className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold px-6"
                >
                  Naar mijn ledenportaal
                </Button>
                <Button
                  variant="outline"
                  onClick={() => navigate("/")}
                >
                  Naar startpagina
                </Button>
              </div>
            </div>
          ) : (
            <div className="py-8 space-y-5">
              <div className="w-16 h-16 bg-destructive/10 text-destructive rounded-full flex items-center justify-center mx-auto">
                <AlertCircle className="w-10 h-10" />
              </div>
              <h2 className="text-2xl font-bold font-display">Verificatie mislukt</h2>
              <p className="text-muted-foreground text-sm">
                {verificationError || "We konden uw betaling niet automatisch bevestigen."}
              </p>
              <div className="pt-4 flex justify-center gap-3">
                <Button
                  variant="outline"
                  onClick={() => navigate("/login")}
                >
                  Inloggen op account
                </Button>
                <Button
                  onClick={() => window.location.reload()}
                >
                  Opnieuw proberen
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const duesAmount = membershipConfig ? membershipConfig.amount : 12.0;

  return (
    <div className={embedded ? "w-full" : "container max-w-2xl mx-auto py-16 px-4"}>
      {embedded ? (
        <div className="mb-6">
          <h2 className="text-2xl sm:text-3xl font-display tracking-wide text-foreground">
            Account aanmaken
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            Word lid van {party.partyName} — contributie €{duesAmount.toFixed(2)} per jaar via Stripe (iDEAL, Bancontact, kaart).
          </p>
        </div>
      ) : (
        <div className="text-center mb-10">
          <h1 className="text-4xl font-display mb-2">
            Word lid
          </h1>
          <p className="text-foreground/80">
            Registreer u bij {party.partyName} en steun onze lokale beweging
          </p>
        </div>
      )}

      {isPaymentCancelled && (
        <div className="mb-6 p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-semibold">Betaling geannuleerd</p>
            <p className="text-xs opacity-90 mt-0.5">
              De betaling via Stripe is afgebroken. U kunt zich alsnog registreren of inloggen in uw ledenportaal om de contributie te voldoen.
            </p>
          </div>
        </div>
      )}

      {!embedded && (
        <div className="mb-8 rounded-xl bg-gradient-to-br from-primary/10 via-accent/5 to-transparent border border-primary/20 p-5 shadow-sm">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-primary/20 text-primary flex items-center justify-center shrink-0">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-foreground">
                  Lidmaatschapscontributie: €{duesAmount.toFixed(2)} per jaar
                </div>
                <div className="text-xs text-muted-foreground">
                  Veilig afrekenen via Stripe (iDEAL, Bancontact, Visa/Mastercard)
                </div>
              </div>
            </div>
            <div className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 text-xs font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              Direct lidmaatschap
            </div>
          </div>
        </div>
      )}

      <div className={embedded ? "w-full" : "bg-card p-6 md:p-8 rounded-xl shadow-lg border border-border"}>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
            <div className="grid md:grid-cols-2 gap-6">
              <FormField
                control={form.control}
                name="salutation"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Aanhef</FormLabel>
                    <Select onValueChange={field.onChange} defaultValue={field.value}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="Kies aanhef" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="Dhr.">Dhr.</SelectItem>
                        <SelectItem value="Mevr.">Mevr.</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="fullName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Volledige naam</FormLabel>
                    <FormControl>
                      <Input placeholder="Voor- en achternaam" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>E-mailadres</FormLabel>
                  <FormControl>
                    <Input type="email" placeholder="uw.naam@voorbeeld.nl" {...field} />
                  </FormControl>
                  <FormDescription>
                    Hierop ontvangt u de betaalbevestiging, factuur en ledencorrespondentie.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid md:grid-cols-2 gap-6">
              <FormField
                control={form.control}
                name="address"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Adres</FormLabel>
                    <FormControl>
                      <Input placeholder="Straat en huisnummer" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="city"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Woonplaats</FormLabel>
                    <FormControl>
                      <Input placeholder={`Bijv. ${party.mapCenterName || party.municipalityName}...`} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Gebruikersnaam</FormLabel>
                  <FormControl>
                    <Input placeholder="Kies een gebruikersnaam" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <div className="grid md:grid-cols-2 gap-6">
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Wachtwoord</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Input
                          type={showPassword ? "text" : "password"}
                          placeholder="Minimaal 12 tekens"
                          className="pr-10"
                          {...field}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground focus:outline-none transition-colors"
                          title={showPassword ? "Wachtwoord verbergen" : "Wachtwoord tonen"}
                          aria-label={showPassword ? "Wachtwoord verbergen" : "Wachtwoord tonen"}
                        >
                          {showPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="confirmPassword"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Wachtwoord herhalen</FormLabel>
                    <FormControl>
                      <div className="relative">
                        <Input
                          type={showConfirmPassword ? "text" : "password"}
                          placeholder="Herhaal uw wachtwoord"
                          className="pr-10"
                          {...field}
                        />
                        <button
                          type="button"
                          onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground focus:outline-none transition-colors"
                          title={showConfirmPassword ? "Wachtwoord verbergen" : "Wachtwoord tonen"}
                          aria-label={showConfirmPassword ? "Wachtwoord verbergen" : "Wachtwoord tonen"}
                        >
                          {showConfirmPassword ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </div>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* Password Strength & Verification Feedback */}
            {watchedPassword.length > 0 && (
              <div className="bg-muted/40 border border-border/60 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-muted-foreground" />
                    <span className="text-xs font-semibold text-foreground">Wachtwoordsterkte:</span>
                    <span className={`text-xs font-bold ${passwordStrength.textColor}`}>
                      {passwordStrength.label}
                    </span>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {passwordStrength.checks.length &&
                    passwordStrength.checks.hasUpper &&
                    passwordStrength.checks.hasLower &&
                    passwordStrength.checks.hasNumber &&
                    passwordStrength.checks.hasSpecial
                      ? "Uitstekend beveiligd"
                      : "Tips voor een sterk wachtwoord"}
                  </span>
                </div>

                {/* 4-segment meter */}
                <div className="grid grid-cols-4 gap-1.5 h-1.5">
                  {[1, 2, 3, 4].map((barIndex) => (
                    <div
                      key={barIndex}
                      className={`h-full rounded-full transition-all duration-300 ${
                        barIndex <= passwordStrength.barCount
                          ? passwordStrength.color
                          : "bg-muted"
                      }`}
                    />
                  ))}
                </div>

                {/* Criteria checklist */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                  <div
                    className={`flex items-center gap-1.5 text-[11px] ${
                      passwordStrength.checks.length
                        ? "text-emerald-600 dark:text-emerald-400 font-medium"
                        : "text-muted-foreground"
                    }`}
                  >
                    <Check
                      className={`h-3 w-3 ${
                        passwordStrength.checks.length ? "opacity-100" : "opacity-30"
                      }`}
                    />
                    <span>Min. 12 tekens</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 text-[11px] ${
                      passwordStrength.checks.hasUpper && passwordStrength.checks.hasLower
                        ? "text-emerald-600 dark:text-emerald-400 font-medium"
                        : "text-muted-foreground"
                    }`}
                  >
                    <Check
                      className={`h-3 w-3 ${
                        passwordStrength.checks.hasUpper && passwordStrength.checks.hasLower
                          ? "opacity-100"
                          : "opacity-30"
                      }`}
                    />
                    <span>Hoofd- & kleine letter</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 text-[11px] ${
                      passwordStrength.checks.hasNumber
                        ? "text-emerald-600 dark:text-emerald-400 font-medium"
                        : "text-muted-foreground"
                    }`}
                  >
                    <Check
                      className={`h-3 w-3 ${
                        passwordStrength.checks.hasNumber ? "opacity-100" : "opacity-30"
                      }`}
                    />
                    <span>Cijfer (0-9)</span>
                  </div>
                  <div
                    className={`flex items-center gap-1.5 text-[11px] ${
                      passwordStrength.checks.hasSpecial
                        ? "text-emerald-600 dark:text-emerald-400 font-medium"
                        : "text-muted-foreground"
                    }`}
                  >
                    <Check
                      className={`h-3 w-3 ${
                        passwordStrength.checks.hasSpecial ? "opacity-100" : "opacity-30"
                      }`}
                    />
                    <span>Speciaal teken</span>
                  </div>
                </div>

                {/* Match indicator if confirm password is also being typed */}
                {watchedConfirmPassword.length > 0 && (
                  <div className="pt-2 border-t border-border/40 flex items-center gap-1.5 text-xs">
                    {watchedPassword === watchedConfirmPassword ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium flex items-center gap-1">
                        <Check className="h-3.5 w-3.5" /> Wachtwoorden komen exact overeen
                      </span>
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1">
                        <AlertCircle className="h-3.5 w-3.5" /> Wachtwoorden komen nog niet overeen
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            <FormField
              control={form.control}
              name="remarks"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Opmerkingen (optioneel)</FormLabel>
                  <FormControl>
                    <Textarea placeholder="Heeft u nog opmerkingen of interessegebieden?" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Newsletter Subscription Checkbox */}
            <FormField
              control={form.control}
              name="newsletterSubscribed"
              render={({ field }) => (
                <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-lg border border-border p-4 bg-muted/30">
                  <FormControl>
                    <Checkbox
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                  <div className="space-y-1 leading-none">
                    <FormLabel className="cursor-pointer font-medium text-foreground">
                      Ontvang de periodieke {party.partyName}{party.partyShortName ? ` (${party.partyShortName})` : ""} Nieuwsbrief
                    </FormLabel>
                    <FormDescription>
                      Blijf op de hoogte van actuele standpunten, fractieverslagen en bijeenkomsten in {party.municipalityName}.
                    </FormDescription>
                  </div>
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="directDebit"
              render={({ field }) => (
                <FormItem className="flex flex-row items-start space-x-3 space-y-0 rounded-lg border border-border p-4">
                  <FormControl>
                    <Checkbox
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                  <div className="space-y-1 leading-none">
                    <FormLabel className="cursor-pointer font-medium text-foreground">
                      Jaarlijkse verlenging via Stripe
                    </FormLabel>
                    <FormDescription>
                      U rekent nu €{duesAmount.toFixed(2)} af voor het eerste jaar lidmaatschap.
                    </FormDescription>
                  </div>
                </FormItem>
              )}
            />

            <AntiSpamHoneypot value={honeypot} onChange={setHoneypot} />
            <AntiSpamCaptcha onTokenChange={setCaptchaToken} resetKey={captchaResetKey} />

            <Button
              type="submit"
              className="w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold py-3 flex items-center justify-center gap-2 cursor-pointer"
              disabled={isLoading}
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Bezig met account aanmaken...
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" />
                  Registreren & Contributie afrekenen (€{duesAmount.toFixed(2)})
                </>
              )}
            </Button>

            {/* Handmatige Overboeking Hulp Banner */}
            {hasBankIban && (
              <div className="mt-6 p-4 rounded-xl bg-muted/40 border border-border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <Banknote className="w-4 h-4" />
                  </div>
                  <div>
                    <span className="font-semibold text-foreground block">Lukt het lid worden niet via het formulier?</span>
                    <span className="text-muted-foreground block">
                      U kunt de contributie ook direct per bank overmaken naar ons rekeningnummer.
                    </span>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowHelpModal(true)}
                  className="shrink-0 text-xs h-8 gap-1.5 border-primary/30 text-primary hover:bg-primary/10 font-semibold"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  Bekijk bankgegevens
                </Button>
              </div>
            )}

            {!embedded && (
              <div className="mt-5 pt-5 border-t border-border/70 text-center text-sm text-muted-foreground">
                Al lid van {party.partyName}?{" "}
                {onSwitchToLogin ? (
                  <button
                    type="button"
                    onClick={onSwitchToLogin}
                    className="text-accent hover:underline font-semibold cursor-pointer"
                  >
                    Log hier in
                  </button>
                ) : (
                  <Link
                    to={redirectUrl ? `/login?redirect=${encodeURIComponent(redirectUrl)}` : "/login"}
                    className="text-accent hover:underline font-semibold"
                  >
                    Log hier in
                  </Link>
                )}
              </div>
            )}
          </form>
        </Form>
      </div>

      {/* Floating Hulpknop voor snelle toegang */}
      {hasBankIban && (
        <div className="fixed bottom-6 right-6 z-40">
          <Button
            type="button"
            onClick={() => setShowHelpModal(true)}
            className="shadow-xl bg-card text-foreground hover:bg-muted border border-border rounded-full px-4 py-2.5 h-auto text-xs font-semibold flex items-center gap-2 transition-all hover:scale-105 active:scale-95"
          >
            <HelpCircle className="w-4 h-4 text-accent" />
            <span>Hulp bij lid worden?</span>
          </Button>
        </div>
      )}

      {/* Pop-up Modal (opent automatisch na 1,5 minuut of handmatig via knop) */}
      <MembershipHelpModal
        isOpen={showHelpModal}
        onClose={() => {
          setShowHelpModal(false);
          sessionStorage.setItem("membership_help_popup_dismissed", "true");
        }}
        bankIban={membershipConfig?.bankIban}
        bankAccountName={membershipConfig?.bankAccountName}
        amount={membershipConfig?.manualPaymentAmount ?? 25.0}
        customTitle={membershipConfig?.popupTitle}
        customText={membershipConfig?.popupText}
      />
    </div>
  );
}

export default function Register() {
  return <RegisterFormPanel />;
}
