import { useState, useRef } from "react";
import { Link } from "react-router-dom";
import { Facebook, Instagram, Mail, CheckCircle2, ArrowRight, Heart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { useFeatureFlags } from "@/lib/featureFlags";
import { AntiSpamCaptcha, AntiSpamHoneypot } from "@/components/AntiSpamCaptcha";
import { usePartySettings } from "@/context/PartySettingsContext";

export const Footer = () => {
  const features = useFeatureFlags();
  const { settings: party, isDefaultOsl } = usePartySettings();
  const socials = [
    ...(party.facebookUrl ? [{ icon: Facebook, label: "Facebook", href: party.facebookUrl }] : []),
    ...(party.instagramUrl ? [{ icon: Instagram, label: "Instagram", href: party.instagramUrl }] : []),
    ...(party.contactEmail ? [{ icon: Mail, label: "E-mail", href: `mailto:${party.contactEmail}` }] : []),
  ];
  const partyLabel = party.partyShortName ? `${party.partyName} (${party.partyShortName})` : party.partyName;
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = useState(0);
  const [honeypot, setHoneypot] = useState("");
  const formStartedAtRef = useRef(Date.now());

  const handleSubscribe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !email.includes("@")) {
      toast.error("Vul een geldig e-mailadres in.");
      return;
    }
    if (!captchaToken) {
      toast.error("Bevestig eerst de beveiligingscontrole ('Ik ben geen robot').");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/newsletter/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          captchaToken,
          website: honeypot,
          formStartedAt: formStartedAtRef.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCaptchaResetKey((k) => k + 1);
        throw new Error(data.error || "Kon niet aanmelden");
      }
      setSubscribed(true);
      toast.success(data.message || "U bent aangemeld voor onze nieuwsbrief!");
      setEmail("");
      setHoneypot("");
      setCaptchaResetKey((k) => k + 1);
    } catch (err: any) {
      setCaptchaResetKey((k) => k + 1);
      toast.error(err.message || "Fout bij aanmelden.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <footer className="border-t border-border/20 dark:border-accent/20 bg-twente-black transition-colors">
      <div className={`container py-12 grid grid-cols-1 md:grid-cols-2 ${features.newsletter ? "lg:grid-cols-4" : "lg:grid-cols-3"} gap-8`}>
        <div>
          <Link to="/" className="inline-block mb-4 group" aria-label={party.partyName}>
            {party.logoUrl || party.logoDarkUrl ? (
              <>
                <img
                  src={party.logoUrl || party.logoDarkUrl}
                  alt={`${party.partyName} logo`}
                  loading="lazy"
                  decoding="async"
                  className="block dark:hidden h-20 sm:h-24 lg:h-28 w-auto max-w-[240px] object-contain shrink-0 transition-transform duration-300 group-hover:scale-[1.02]"
                />
                <img
                  src={party.logoDarkUrl || party.logoUrl}
                  alt={`${party.partyName} logo`}
                  loading="lazy"
                  decoding="async"
                  className="hidden dark:block h-20 sm:h-24 lg:h-28 w-auto max-w-[240px] object-contain shrink-0 transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </>
            ) : isDefaultOsl ? (
              <>
                <img
                  src="/assets/osl-logo-light-480.webp?v=osl5"
                  srcSet="/assets/osl-logo-light-256.webp?v=osl5 256w, /assets/osl-logo-light-480.webp?v=osl5 480w"
                  sizes="(max-width: 640px) 180px, 240px"
                  alt={`${party.partyName} logo`}
                  width="240"
                  height="128"
                  loading="lazy"
                  decoding="async"
                  onError={(e) => {
                    const img = e.target as HTMLImageElement;
                    if (!img.dataset.fallback) {
                      img.dataset.fallback = "1";
                      img.srcset = "";
                      img.src = "/assets/osl-logo-light.png?v=osl4";
                    }
                  }}
                  className="block dark:hidden h-24 sm:h-28 lg:h-32 w-auto max-w-full object-contain shrink-0 transition-transform duration-300 group-hover:scale-[1.02]"
                />
                <img
                  src="/assets/osl-logo-dark-480.webp?v=osl5"
                  srcSet="/assets/osl-logo-dark-256.webp?v=osl5 256w, /assets/osl-logo-dark-480.webp?v=osl5 480w"
                  sizes="(max-width: 640px) 180px, 240px"
                  alt={`${party.partyName} logo`}
                  width="240"
                  height="128"
                  loading="lazy"
                  decoding="async"
                  onError={(e) => {
                    const img = e.target as HTMLImageElement;
                    if (!img.dataset.fallback) {
                      img.dataset.fallback = "1";
                      img.srcset = "";
                      img.src = "/assets/osl-logo-dark.png?v=osl4";
                    }
                  }}
                  className="hidden dark:block h-24 sm:h-28 lg:h-32 w-auto max-w-full object-contain shrink-0 transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </>
            ) : (
              <div className="inline-flex flex-col border-l-2 border-accent pl-3 py-1">
                <span className="font-display text-2xl font-bold tracking-tight text-foreground leading-none">
                  {party.partyName}
                </span>
                <span className="text-[11px] uppercase tracking-widest text-accent mt-1">
                  Gemeente {party.municipalityName}
                </span>
              </div>
            )}
          </Link>
          <p className="text-sm text-muted-foreground leading-relaxed">
            {party.slogan || `Een lokale stem voor ${party.municipalityName}.`}
          </p>
          <div className="flex gap-2 mt-5">
            {socials.map((s) => (
              <a
                key={s.label}
                href={s.href}
                aria-label={s.label}
                target="_blank"
                rel="noopener noreferrer"
                className="w-9 h-9 inline-flex items-center justify-center rounded-sm border border-accent/40 text-accent hover:bg-accent hover:text-accent-foreground transition-colors"
              >
                <s.icon className="w-4 h-4" />
              </a>
            ))}
          </div>
        </div>

        <div>
          <h4 className="font-display text-lg text-accent mb-3">Navigatie</h4>
          <ul className="space-y-2 text-sm">
            <li><Link to="/" className="text-muted-foreground hover:text-accent transition-colors">Home</Link></li>
            <li><Link to="/fractie" className="text-muted-foreground hover:text-accent transition-colors">Fractie</Link></li>
            <li><Link to="/standpunten" className="text-muted-foreground hover:text-accent transition-colors">Standpunten</Link></li>
            <li><Link to="/agenda" className="text-muted-foreground hover:text-accent transition-colors">Agenda</Link></li>
            <li><Link to="/nieuws" className="text-muted-foreground hover:text-accent transition-colors">Nieuws</Link></li>
            <li><Link to="/contact" className="text-muted-foreground hover:text-accent transition-colors">Contact</Link></li>
          </ul>
        </div>

        <div>
          <h4 className="font-display text-lg text-accent mb-3">Gemeente & Steun</h4>
          <div className="text-sm text-muted-foreground leading-relaxed mb-4 space-y-1">
            <p>Gemeente {party.municipalityName}</p>
            {party.postalAddress && <p>{party.postalAddress}</p>}
            {party.contactEmail && (
              <p>
                <a href={`mailto:${party.contactEmail}`} className="hover:text-accent transition-colors">
                  {party.contactEmail}
                </a>
              </p>
            )}
            {party.kvkNumber && (
              <p className="text-xs text-muted-foreground/90">
                KvK: <span className="font-mono tabular-nums text-foreground/90">{party.kvkNumber}</span>
              </p>
            )}
            {party.donationIban && (
              <p className="text-xs text-muted-foreground/90">
                IBAN: <span className="font-mono tabular-nums text-foreground/90">{party.donationIban}</span>
              </p>
            )}
            <p className="text-xs text-muted-foreground/80 pt-0.5">Fractiekamer {party.partyName}</p>
          </div>

          <div className="pt-2 border-t border-accent/20">
            <Link to="/doneren" className="inline-block w-full">
              <Button
                variant="outline"
                className="w-full border-rose-500/40 text-rose-400 hover:bg-rose-500/10 hover:text-rose-300 hover:border-rose-400 uppercase tracking-wider text-xs font-semibold h-9 flex items-center justify-center gap-2 shadow-xs"
              >
                <Heart className="w-3.5 h-3.5 fill-rose-500 text-rose-500" />
                <span>Steun onze partij (Doneren)</span>
              </Button>
            </Link>
          </div>
        </div>

        {features.newsletter && (
        <div>
          <h4 className="font-display text-lg text-accent mb-3">Nieuwsbrief</h4>
          <p className="text-xs text-muted-foreground leading-relaxed mb-3">
            Ontvang periodiek onze fractie-updates, video's en verslagen uit de gemeenteraad per e-mail.
          </p>
          {subscribed ? (
            <div className="space-y-2">
              <div className="bg-accent/15 border border-accent/40 rounded p-3 text-xs text-accent flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Bedankt voor uw aanmelding!</span>
              </div>
              <div className="text-[11px] text-muted-foreground/70">
                <Link to="/nieuwsbrief/afmelden" className="hover:text-accent hover:underline transition-colors">
                  Nieuwsbrief afmelden
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubscribe} className="space-y-2">
              <div className="relative">
                <Input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Uw e-mailadres..."
                  className="bg-background/80 border-accent/30 text-xs h-9 pr-9"
                />
                <Mail className="w-4 h-4 text-muted-foreground absolute right-2.5 top-2.5 pointer-events-none" />
              </div>
              <AntiSpamHoneypot value={honeypot} onChange={setHoneypot} />
              <Button
                type="submit"
                disabled={loading}
                className="w-full bg-primary hover:bg-primary/90 text-primary-foreground uppercase tracking-wider text-[11px] font-semibold h-8"
              >
                {loading ? "Bezig..." : (
                  <span className="flex items-center justify-center gap-1.5">
                    <span>Aanmelden</span>
                    <ArrowRight className="w-3 h-3" />
                  </span>
                )}
              </Button>
              <div className="text-[11px] text-muted-foreground/70 pt-1 text-right">
                <Link to="/nieuwsbrief/afmelden" className="hover:text-accent hover:underline transition-colors">
                  Nieuwsbrief afmelden
                </Link>
              </div>
              <AntiSpamCaptcha variant="compact" onTokenChange={setCaptchaToken} resetKey={captchaResetKey} className="pt-1" />
            </form>
          )}
        </div>
        )}
      </div>
      <div className="border-t border-accent/10">
        <div className="container py-5 flex flex-col md:flex-row justify-between items-center gap-3 text-xs text-muted-foreground">
          <p>© {new Date().getFullYear()} {partyLabel} — Lokale partij {party.municipalityName}.</p>

          <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-medium">
            <Link to="/privacyverklaring" className="hover:text-accent transition-colors">
              Privacyverklaring
            </Link>
            <span className="text-muted-foreground/40">•</span>
            <Link to="/algemene-voorwaarden" className="hover:text-accent transition-colors">
              Algemene voorwaarden
            </Link>
            <span className="text-muted-foreground/40">•</span>
            <Link to="/verwerkingsreglement" className="hover:text-accent transition-colors">
              Verwerkingsreglement
            </Link>
          </div>

          <span className="text-accent/70 uppercase tracking-widest text-[11px]">{party.slogan || "Dichtbij de inwoner"}</span>
        </div>
      </div>
    </footer>
  );
};
