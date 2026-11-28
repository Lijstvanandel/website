import { useEffect, useRef, useState, useCallback } from "react";
import { ShieldCheck, Check, Loader2, RefreshCw, AlertCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export type CaptchaProviderType = "turnstile" | "recaptcha" | "builtin" | "off";

interface CaptchaConfigResponse {
  provider: CaptchaProviderType;
  siteKey: string | null;
  powDifficulty: number;
  challengeToken: string | null;
}

interface AntiSpamCaptchaProps {
  onTokenChange: (token: string | null) => void;
  resetKey?: number;
  variant?: "default" | "compact";
  className?: string;
}

interface AntiSpamHoneypotProps {
  value: string;
  onChange: (value: string) => void;
}

export function AntiSpamHoneypot({ value, onChange }: AntiSpamHoneypotProps) {
  return (
    <div
      aria-hidden="true"
      className="absolute -left-[9999px] top-auto w-px h-px overflow-hidden opacity-0 pointer-events-none"
    >
      <label htmlFor="hp_website_field">Website</label>
      <input
        id="hp_website_field"
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

// Pure-JS SHA-256 fallback for non-HTTPS LAN/IP origins where window.crypto.subtle is unavailable
function sha256PureJsHex(input: string): string {
  const utf8 = unescape(encodeURIComponent(input));
  const msgLen = utf8.length;
  const words: number[] = [];
  for (let i = 0; i < msgLen; i++) {
    words[i >> 2] |= (utf8.charCodeAt(i) & 0xff) << ((3 - (i % 4)) * 8);
  }
  const bitLen = msgLen * 8;
  words[bitLen >> 5] |= 0x80 << (24 - (bitLen % 32));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));
  const w = new Array<number>(64);

  for (let i = 0; i < words.length; i += 16) {
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      if (t < 16) {
        w[t] = words[i + t] | 0;
      } else {
        const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
        const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
      }
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[t] + w[t]) | 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }
    H[0] = (H[0] + a) | 0;
    H[1] = (H[1] + b) | 0;
    H[2] = (H[2] + c) | 0;
    H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0;
    H[5] = (H[5] + f) | 0;
    H[6] = (H[6] + g) | 0;
    H[7] = (H[7] + h) | 0;
  }

  return H.map((val) => (val >>> 0).toString(16).padStart(8, "0")).join("");
}

async function computeSha256Hex(input: string): Promise<string> {
  if (typeof window !== "undefined" && window.crypto?.subtle) {
    const encoded = new TextEncoder().encode(input);
    const buffer = await window.crypto.subtle.digest("SHA-256", encoded);
    const bytes = new Uint8Array(buffer);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }
  return sha256PureJsHex(input);
}

async function solvePowChallenge(challengeToken: string, difficulty: number): Promise<string> {
  const prefix = "0".repeat(Math.max(2, Math.min(6, difficulty || 3)));
  let counter = 0;
  while (counter < 2000000) {
    const hex = await computeSha256Hex(`${challengeToken}:${counter}`);
    if (hex.startsWith(prefix)) {
      return `bw:1:${challengeToken}:${counter}`;
    }
    counter += 1;
    if (counter % 500 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  throw new Error("Kon beveiligingsberekening niet voltooien.");
}

// Singleton script loaders for external Turnstile / reCAPTCHA providers
let turnstileLoaderPromise: Promise<void> | null = null;
function loadTurnstileScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if ((window as any).turnstile) return Promise.resolve();
  if (turnstileLoaderPromise) return turnstileLoaderPromise;

  turnstileLoaderPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-antispam="turnstile"]');
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("Turnstile script fout")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.setAttribute("data-antispam", "turnstile");
    script.onload = () => resolve();
    script.onerror = () => {
      turnstileLoaderPromise = null;
      reject(new Error("Kon Cloudflare Turnstile niet laden."));
    };
    document.head.appendChild(script);
  });
  return turnstileLoaderPromise;
}

let recaptchaLoaderPromise: Promise<void> | null = null;
function loadRecaptchaScript(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if ((window as any).grecaptcha?.render) return Promise.resolve();
  if (recaptchaLoaderPromise) return recaptchaLoaderPromise;

  recaptchaLoaderPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-antispam="recaptcha"]');
    if (existing) {
      existing.addEventListener("load", () => resolve());
      existing.addEventListener("error", () => reject(new Error("reCAPTCHA script fout")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://www.google.com/recaptcha/api.js?render=explicit&hl=nl";
    script.async = true;
    script.defer = true;
    script.setAttribute("data-antispam", "recaptcha");
    script.onload = () => resolve();
    script.onerror = () => {
      recaptchaLoaderPromise = null;
      reject(new Error("Kon Google reCAPTCHA niet laden."));
    };
    document.head.appendChild(script);
  });
  return recaptchaLoaderPromise;
}

export function AntiSpamCaptcha({
  onTokenChange,
  resetKey = 0,
  variant = "default",
  className,
}: AntiSpamCaptchaProps) {
  const [config, setConfig] = useState<CaptchaConfigResponse | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const widgetContainerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | number | null>(null);
  const onTokenChangeRef = useRef(onTokenChange);
  onTokenChangeRef.current = onTokenChange;

  const fetchConfigOrChallenge = useCallback(async (isReset: boolean) => {
    setLoadingConfig(true);
    setErrorMsg(null);
    setVerified(false);
    onTokenChangeRef.current(null);

    try {
      const res = isReset
        ? await fetch("/api/security/challenge", { method: "POST" })
        : await fetch("/api/security/captcha-config");
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Kon beveiligingscontrole niet laden.");
      }

      setConfig((prev) => ({
        provider: data.provider || prev?.provider || "builtin",
        siteKey: data.siteKey !== undefined ? data.siteKey : prev?.siteKey || null,
        powDifficulty: Number(data.powDifficulty || 3),
        challengeToken: data.challengeToken || null,
      }));

      if (data.provider === "off") {
        setVerified(true);
        onTokenChangeRef.current("disabled");
      }
    } catch {
      setErrorMsg("Beveiligingscontrole tijdelijk niet beschikbaar.");
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  // Load initial config
  useEffect(() => {
    fetchConfigOrChallenge(false);
  }, [fetchConfigOrChallenge]);

  // Handle resetKey increments
  const initialRenderRef = useRef(true);
  useEffect(() => {
    if (initialRenderRef.current) {
      initialRenderRef.current = false;
      return;
    }

    setVerified(false);
    onTokenChangeRef.current(null);

    if (config?.provider === "turnstile" && (window as any).turnstile && widgetIdRef.current !== null) {
      try {
        (window as any).turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore
      }
      return;
    }

    if (config?.provider === "recaptcha" && (window as any).grecaptcha?.reset && widgetIdRef.current !== null) {
      try {
        (window as any).grecaptcha.reset(widgetIdRef.current);
      } catch {
        // ignore
      }
      return;
    }

    if (config?.provider === "builtin") {
      fetchConfigOrChallenge(true);
    }
  }, [resetKey, config?.provider, fetchConfigOrChallenge]);

  // Mount Turnstile or reCAPTCHA external widget
  useEffect(() => {
    if (!config || (config.provider !== "turnstile" && config.provider !== "recaptcha") || !config.siteKey) {
      return;
    }

    let cancelled = false;
    const container = widgetContainerRef.current;
    if (!container) return;

    const mountWidget = async () => {
      try {
        if (config.provider === "turnstile") {
          await loadTurnstileScript();
          if (cancelled || !widgetContainerRef.current || !(window as any).turnstile) return;
          widgetContainerRef.current.innerHTML = "";
          widgetIdRef.current = (window as any).turnstile.render(widgetContainerRef.current, {
            sitekey: config.siteKey,
            theme: "auto",
            size: variant === "compact" ? "compact" : "normal",
            callback: (tok: string) => {
              setVerified(true);
              setErrorMsg(null);
              onTokenChangeRef.current(tok);
            },
            "expired-callback": () => {
              setVerified(false);
              onTokenChangeRef.current(null);
            },
            "error-callback": () => {
              setVerified(false);
              onTokenChangeRef.current(null);
              setErrorMsg("Cloudflare verificatie mislukt. Probeer opnieuw.");
            },
          });
        } else if (config.provider === "recaptcha") {
          await loadRecaptchaScript();
          if (cancelled || !widgetContainerRef.current || !(window as any).grecaptcha) return;
          (window as any).grecaptcha.ready(() => {
            if (cancelled || !widgetContainerRef.current) return;
            widgetContainerRef.current.innerHTML = "";
            widgetIdRef.current = (window as any).grecaptcha.render(widgetContainerRef.current, {
              sitekey: config.siteKey,
              size: variant === "compact" ? "compact" : "normal",
              callback: (tok: string) => {
                setVerified(true);
                setErrorMsg(null);
                onTokenChangeRef.current(tok);
              },
              "expired-callback": () => {
                setVerified(false);
                onTokenChangeRef.current(null);
              },
              "error-callback": () => {
                setVerified(false);
                onTokenChangeRef.current(null);
                setErrorMsg("Google reCAPTCHA verificatie mislukt.");
              },
            });
          });
        }
      } catch (err: any) {
        if (!cancelled) {
          setErrorMsg(err?.message || "Kon beveiligingswidget niet laden.");
        }
      }
    };

    mountWidget();

    return () => {
      cancelled = true;
      if (config.provider === "turnstile" && (window as any).turnstile && widgetIdRef.current !== null) {
        try {
          (window as any).turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore
        }
      }
      widgetIdRef.current = null;
    };
  }, [config?.provider, config?.siteKey, variant]);

  const handleBuiltinVerify = async () => {
    if (verifying || verified) return;
    if (!config?.challengeToken) {
      await fetchConfigOrChallenge(true);
      return;
    }

    setVerifying(true);
    setErrorMsg(null);
    try {
      const solvedToken = await solvePowChallenge(config.challengeToken, config.powDifficulty);
      setVerified(true);
      onTokenChangeRef.current(solvedToken);
    } catch {
      setErrorMsg("Verificatie mislukt. Probeer het opnieuw.");
      onTokenChangeRef.current(null);
    } finally {
      setVerifying(false);
    }
  };

  if (config?.provider === "off") {
    return null;
  }

  if (config?.provider === "turnstile" || config?.provider === "recaptcha") {
    return (
      <div className={cn("space-y-1.5", className)}>
        <div
          ref={widgetContainerRef}
          className={cn(
            "min-h-[65px] flex items-center",
            variant === "compact" && "origin-left scale-[0.88] -my-1"
          )}
        />
        {errorMsg && (
          <p className="text-[11px] text-destructive flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{errorMsg}</span>
          </p>
        )}
      </div>
    );
  }

  // Built-in cryptografische anti-spam controle (actief tot Cloudflare/Google sleutels zijn ingesteld)
  const isCompact = variant === "compact";

  return (
    <div className={cn("space-y-1", className)}>
      <div
        className={cn(
          "flex items-center justify-between gap-2 rounded-lg border transition-colors",
          verified
            ? "bg-emerald-500/10 border-emerald-500/40"
            : errorMsg
              ? "bg-destructive/10 border-destructive/40"
              : "bg-muted/35 border-border/90 hover:border-accent/45",
          isCompact ? "px-2.5 py-1.5" : "px-3.5 py-2.5"
        )}
      >
        <button
          type="button"
          onClick={handleBuiltinVerify}
          disabled={loadingConfig || verifying || verified}
          aria-checked={verified}
          role="checkbox"
          className={cn(
            "flex items-center gap-2.5 text-left flex-1 min-w-0 focus:outline-none",
            verified ? "cursor-default" : "cursor-pointer"
          )}
        >
          <span
            className={cn(
              "flex items-center justify-center rounded border shrink-0 transition-all",
              isCompact ? "w-4 h-4" : "w-5 h-5",
              verified
                ? "bg-emerald-600 border-emerald-600 text-white"
                : verifying
                  ? "border-accent bg-accent/10 text-accent"
                  : "border-muted-foreground/50 bg-background hover:border-accent"
            )}
          >
            {verifying || loadingConfig ? (
              <Loader2 className={cn("animate-spin", isCompact ? "w-3 h-3" : "w-3.5 h-3.5")} />
            ) : verified ? (
              <Check className={cn("stroke-[3]", isCompact ? "w-3 h-3" : "w-3.5 h-3.5")} />
            ) : null}
          </span>

          <div className="min-w-0 leading-tight">
            <span
              className={cn(
                "block font-medium truncate",
                isCompact ? "text-xs" : "text-sm",
                verified ? "text-emerald-700 dark:text-emerald-300" : "text-foreground"
              )}
            >
              {loadingConfig
                ? "Beveiliging laden..."
                : verifying
                  ? "Beveiliging controleren..."
                  : verified
                    ? "Geverifieerd (geen robot)"
                    : "Ik ben geen robot"}
            </span>
            {!isCompact && (
              <span className="block text-[11px] text-muted-foreground mt-0.5">
                {verified
                  ? "Anti-spam beveiliging actief"
                  : "Klik ter bescherming tegen automatische spam"}
              </span>
            )}
          </div>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {!verified && !loadingConfig && (
            <button
              type="button"
              onClick={() => fetchConfigOrChallenge(true)}
              title="Beveiligingscontrole vernieuwen"
              className="p-1 text-muted-foreground hover:text-foreground rounded transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
          <div className="flex items-center gap-1 text-accent/85" title="OSL Anti-Spam Shield">
            <ShieldCheck className={cn(isCompact ? "w-4 h-4" : "w-5 h-5")} />
          </div>
        </div>
      </div>

      {errorMsg && (
        <p className="text-[11px] text-destructive flex items-center gap-1">
          <AlertCircle className="w-3 h-3 shrink-0" />
          <span>{errorMsg}</span>
        </p>
      )}
    </div>
  );
}
