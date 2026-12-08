import React, { useEffect, useState } from "react";
import {
  ShieldCheck,
  ShieldAlert,
  Smartphone,
  Copy,
  Check,
  Download,
  KeyRound,
  RefreshCw,
  Loader2,
  Lock,
  AlertTriangle,
  Eye,
  EyeOff,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/context/AuthContext";
import { fetchWithAuth, safeJson } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";

interface TwoFactorStatusResponse {
  eligible: boolean;
  enabled: boolean;
  enabledAt?: string | null;
  recoveryCodesRemaining: number;
  hasPendingSetup?: boolean;
}

interface SetupPayload {
  qrCodeDataUrl: string;
  manualKey: string;
  issuer: string;
  accountLabel: string;
}

export function isUserEligibleForTwoFactor(role?: string | null): boolean {
  const normalized = String(role || "").trim().toLowerCase();
  if (!normalized) return false;
  return normalized !== "member" && normalized !== "lid";
}

interface TwoFactorSettingsCardProps {
  embedded?: boolean;
}

export function TwoFactorSettingsCard({ embedded = false }: TwoFactorSettingsCardProps) {
  const { user, updateUser } = useAuth();
  const [status, setStatus] = useState<TwoFactorStatusResponse>({
    eligible: isUserEligibleForTwoFactor(user?.role),
    enabled: Boolean(user?.twoFactorEnabled),
    enabledAt: user?.twoFactorEnabledAt || null,
    recoveryCodesRemaining: user?.twoFactorRecoveryCodesRemaining ?? 0,
  });
  const [loadingStatus, setLoadingStatus] = useState(false);

  // Setup state
  const [setupData, setSetupData] = useState<SetupPayload | null>(null);
  const [startingSetup, setStartingSetup] = useState(false);
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmingSetup, setConfirmingSetup] = useState(false);
  const [copiedKey, setCopiedKey] = useState(false);

  // Recovery codes display state (shown once after enabling or regenerating)
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Disable / Regenerate dialog state
  const [actionDialog, setActionDialog] = useState<"disable" | "regenerate" | null>(null);
  const [actionPassword, setActionPassword] = useState("");
  const [actionCode, setActionCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submittingAction, setSubmittingAction] = useState(false);

  const eligible =
    user?.twoFactorEligible !== undefined
      ? Boolean(user.twoFactorEligible)
      : isUserEligibleForTwoFactor(user?.role);

  useEffect(() => {
    if (!user || !eligible) return;
    let active = true;
    const loadStatus = async () => {
      try {
        setLoadingStatus(true);
        const res = await fetchWithAuth("/api/auth/2fa/status");
        if (!res.ok) return;
        const data = await safeJson<TwoFactorStatusResponse>(res);
        if (active && data) {
          setStatus(data);
        }
      } catch {
        // Fallback to cached user state
      } finally {
        if (active) setLoadingStatus(false);
      }
    };
    loadStatus();
    return () => {
      active = false;
    };
  }, [user?.id, user?.role, eligible]);

  if (!user || !eligible || !status.eligible) {
    return null;
  }

  const handleStartSetup = async () => {
    try {
      setStartingSetup(true);
      setFreshRecoveryCodes(null);
      const res = await fetchWithAuth("/api/auth/2fa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await safeJson<SetupPayload & { error?: string }>(res);
      if (!res.ok || !data?.qrCodeDataUrl) {
        toast.error(data?.error || "Kon Google Authenticator koppeling niet starten.");
        return;
      }
      setSetupData(data);
      setConfirmCode("");
    } catch {
      toast.error("Netwerkfout bij starten van 2FA-configuratie.");
    } finally {
      setStartingSetup(false);
    }
  };

  const handleConfirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = confirmCode.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(cleaned)) {
      toast.error("Voer een geldige 6-cijferige code uit Google Authenticator in.");
      return;
    }

    try {
      setConfirmingSetup(true);
      const res = await fetchWithAuth("/api/auth/2fa/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: cleaned }),
      });
      const data = await safeJson<{
        message?: string;
        recoveryCodes?: string[];
        user?: any;
        token?: string;
        error?: string;
      }>(res);

      if (!res.ok) {
        toast.error(data?.error || "Verificatiecode ongeldig. Probeer het opnieuw.");
        return;
      }

      if (data?.user) {
        updateUser(data.user, data.token);
      }
      setStatus({
        eligible: true,
        enabled: true,
        enabledAt: data?.user?.twoFactorEnabledAt || new Date().toISOString(),
        recoveryCodesRemaining: data?.recoveryCodes?.length ?? 8,
      });
      setSetupData(null);
      setConfirmCode("");
      if (Array.isArray(data?.recoveryCodes) && data.recoveryCodes.length > 0) {
        setFreshRecoveryCodes(data.recoveryCodes);
      }
      toast.success(data?.message || "Tweestapsverificatie is ingeschakeld.");
    } catch {
      toast.error("Netwerkfout bij bevestigen van 2FA.");
    } finally {
      setConfirmingSetup(false);
    }
  };

  const handleCopyManualKey = async () => {
    if (!setupData?.manualKey) return;
    try {
      await navigator.clipboard.writeText(setupData.manualKey.replace(/\s+/g, ""));
      setCopiedKey(true);
      toast.success("Geheime sleutel gekopieerd naar klembord.");
      setTimeout(() => setCopiedKey(false), 2000);
    } catch {
      toast.error("Kopiëren mislukt. Selecteer de sleutel handmatig.");
    }
  };

  const handleCopyRecoveryCodes = async () => {
    if (!freshRecoveryCodes?.length) return;
    const content = [
      "Onafhankelijk Steenwijkerland — Eenmalige 2FA Herstelcodes",
      `Account: ${user.email || user.username}`,
      `Aangemaakt: ${new Date().toLocaleString("nl-NL")}`,
      "",
      ...freshRecoveryCodes,
      "",
      "Bewaar deze codes op een veilige plek. Elke code kan slechts één keer worden gebruikt.",
    ].join("\n");
    try {
      await navigator.clipboard.writeText(content);
      setCopiedCodes(true);
      toast.success("Herstelcodes gekopieerd naar klembord.");
      setTimeout(() => setCopiedCodes(false), 2000);
    } catch {
      toast.error("Kopiëren mislukt.");
    }
  };

  const handleDownloadRecoveryCodes = () => {
    if (!freshRecoveryCodes?.length) return;
    const content = [
      "Onafhankelijk Steenwijkerland — Eenmalige 2FA Herstelcodes",
      `Account: ${user.email || user.username}`,
      `Aangemaakt: ${new Date().toLocaleString("nl-NL")}`,
      "",
      ...freshRecoveryCodes,
      "",
      "Bewaar deze codes op een veilige plek. Elke code kan slechts één keer worden gebruikt.",
    ].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `osl-2fa-herstelcodes-${user.username || "account"}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const closeActionDialog = () => {
    setActionDialog(null);
    setActionPassword("");
    setActionCode("");
    setShowPassword(false);
  };

  const handleSubmitAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionDialog) return;
    if (!actionPassword || !actionCode.trim()) {
      toast.error("Vul zowel uw wachtwoord als uw verificatiecode in.");
      return;
    }

    const endpoint =
      actionDialog === "disable"
        ? "/api/auth/2fa/disable"
        : "/api/auth/2fa/recovery-codes/regenerate";

    try {
      setSubmittingAction(true);
      const res = await fetchWithAuth(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: actionPassword,
          code: actionCode.trim(),
        }),
      });
      const data = await safeJson<{
        message?: string;
        recoveryCodes?: string[];
        user?: any;
        token?: string;
        error?: string;
      }>(res);

      if (!res.ok) {
        toast.error(data?.error || "Actie mislukt. Controleer uw wachtwoord en code.");
        return;
      }

      if (data?.user) {
        updateUser(data.user, data.token);
      }

      if (actionDialog === "disable") {
        setStatus({
          eligible: true,
          enabled: false,
          enabledAt: null,
          recoveryCodesRemaining: 0,
        });
        setFreshRecoveryCodes(null);
        toast.success(data?.message || "Tweestapsverificatie is uitgeschakeld.");
      } else {
        const codes = Array.isArray(data?.recoveryCodes) ? data.recoveryCodes : [];
        setStatus((prev) => ({
          ...prev,
          enabled: true,
          recoveryCodesRemaining: codes.length,
        }));
        setFreshRecoveryCodes(codes);
        toast.success(data?.message || "Nieuwe herstelcodes zijn aangemaakt.");
      }

      closeActionDialog();
    } catch {
      toast.error("Netwerkfout bij bijwerken van 2FA-instellingen.");
    } finally {
      setSubmittingAction(false);
    }
  };

  const formatEnabledDate = (iso?: string | null) => {
    if (!iso) return null;
    try {
      return new Date(iso).toLocaleDateString("nl-NL", {
        day: "numeric",
        month: "long",
        year: "numeric",
      });
    } catch {
      return null;
    }
  };

  const content = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {status.enabled ? (
              <ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0" />
            ) : (
              <Smartphone className="w-5 h-5 text-accent shrink-0" />
            )}
            <h2 className="text-xl font-display text-foreground">
              Tweestapsverificatie (2FA)
            </h2>
          </div>
          <p className="text-xs text-muted-foreground leading-relaxed">
            Optionele extra beveiliging met Google Authenticator voor functionele rollen.
          </p>
        </div>

        {loadingStatus ? (
          <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
        ) : status.enabled ? (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
            <ShieldCheck className="w-3.5 h-3.5" />
            Actief
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-muted text-muted-foreground border border-border">
            Uitgeschakeld
          </span>
        )}
      </div>

      {/* Vers gegenereerde eenmalige herstelcodes */}
      {freshRecoveryCodes && freshRecoveryCodes.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <p className="font-semibold text-foreground">
                Bewaar uw eenmalige herstelcodes veilig
              </p>
              <p className="text-muted-foreground leading-relaxed">
                Deze codes worden maar één keer getoond. Gebruik een herstelcode als u tijdelijk geen toegang heeft tot Google Authenticator.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 bg-background/80 rounded-lg p-3 border border-border/80 font-mono text-xs">
            {freshRecoveryCodes.map((code) => (
              <div
                key={code}
                className="text-center py-1 px-2 rounded bg-muted/60 text-foreground tracking-wider font-semibold"
              >
                {code}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleCopyRecoveryCodes}
              className="text-xs h-8 gap-1.5"
            >
              {copiedCodes ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCodes ? "Gekopieerd" : "Kopieer codes"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleDownloadRecoveryCodes}
              className="text-xs h-8 gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              Download .txt
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setFreshRecoveryCodes(null)}
              className="text-xs h-8 ml-auto"
            >
              Ik heb ze opgeslagen
            </Button>
          </div>
        </div>
      )}

      {/* Situatie A: 2FA is actief */}
      {status.enabled ? (
        <div className="space-y-3">
          <div className="rounded-xl bg-muted/40 border border-border/70 p-3.5 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Authenticator-app</span>
              <span className="font-semibold text-foreground">Google Authenticator (TOTP)</span>
            </div>
            {formatEnabledDate(status.enabledAt) && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Ingeschakeld op</span>
                <span className="font-medium text-foreground">{formatEnabledDate(status.enabledAt)}</span>
              </div>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Herstelcodes over</span>
              <span
                className={`font-semibold ${
                  status.recoveryCodesRemaining <= 2
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-foreground"
                }`}
              >
                {status.recoveryCodesRemaining} van 8
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setActionDialog("regenerate")}
              className="text-xs h-9 gap-1.5 flex-1 min-w-[160px]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Nieuwe herstelcodes
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setActionDialog("disable")}
              className="text-xs h-9 gap-1.5 text-destructive border-destructive/30 hover:bg-destructive/10 flex-1 min-w-[140px]"
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              2FA uitschakelen
            </Button>
          </div>
        </div>
      ) : setupData ? (
        /* Situatie B: 2FA wordt nu gekoppeld */
        <form onSubmit={handleConfirmSetup} className="space-y-4">
          <div className="rounded-xl bg-muted/30 border border-border p-4 space-y-3">
            <p className="text-xs font-semibold text-foreground">
              Stap 1 — Scan deze QR-code met Google Authenticator
            </p>
            <div className="flex justify-center">
              <div className="bg-white p-2.5 rounded-xl border border-border shadow-xs">
                <img
                  src={setupData.qrCodeDataUrl}
                  alt="QR-code voor Google Authenticator"
                  className="w-44 h-44 object-contain"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[11px] text-muted-foreground">
                Kunt u niet scannen? Voer deze sleutel handmatig in bij Google Authenticator (op basis van tijd):
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] font-mono bg-background border border-border rounded-md px-2.5 py-2 text-foreground select-all break-all">
                  {setupData.manualKey}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleCopyManualKey}
                  className="h-8 px-2.5 shrink-0"
                  title="Sleutel kopiëren"
                >
                  {copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                </Button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="two-factor-confirm-code" className="text-xs font-semibold text-foreground block">
              Stap 2 — Voer de 6-cijferige code uit Google Authenticator in
            </label>
            <Input
              id="two-factor-confirm-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={confirmCode}
              onChange={(e) => setConfirmCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="text-center font-mono text-lg tracking-[0.4em] h-11"
              required
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={confirmingSetup || confirmCode.length !== 6}
              className="flex-1 text-xs font-semibold h-9 gap-1.5"
            >
              {confirmingSetup ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Controleren...
                </>
              ) : (
                <>
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Bevestigen & inschakelen
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={confirmingSetup}
              onClick={() => {
                setSetupData(null);
                setConfirmCode("");
              }}
              className="text-xs h-9"
            >
              Annuleren
            </Button>
          </div>
        </form>
      ) : (
        /* Situatie C: 2FA nog niet geconfigureerd */
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground leading-relaxed">
            Wanneer u 2FA inschakelt, vraagt het portaal bij elke inlogpoging naast uw wachtwoord om een eenmalige 6-cijferige code uit de Google Authenticator-app op uw telefoon.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={handleStartSetup}
            disabled={startingSetup}
            className="w-full text-xs font-semibold h-10 gap-2 border-accent/40 hover:border-accent hover:bg-accent/10"
          >
            {startingSetup ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                QR-code genereren...
              </>
            ) : (
              <>
                <KeyRound className="w-4 h-4 text-accent" />
                2FA instellen met Google Authenticator
              </>
            )}
          </Button>
        </div>
      )}

      {/* Dialoog voor uitschakelen of herstelcodes vernieuwen */}
      <Dialog open={actionDialog !== null} onOpenChange={(open) => !open && closeActionDialog()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {actionDialog === "disable" ? (
                <>
                  <ShieldAlert className="w-5 h-5 text-destructive" />
                  Tweestapsverificatie uitschakelen
                </>
              ) : (
                <>
                  <RefreshCw className="w-5 h-5 text-accent" />
                  Nieuwe herstelcodes aanmaken
                </>
              )}
            </DialogTitle>
            <DialogDescription>
              {actionDialog === "disable"
                ? "Bevestig met uw huidige wachtwoord en een geldige Google Authenticator code (of herstelcode) om 2FA uit te schakelen."
                : "Uw huidige herstelcodes worden direct ongeldig en vervangen door 8 nieuwe codes."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmitAction} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <label htmlFor="tfa-action-password" className="text-xs font-semibold text-foreground">
                Huidig wachtwoord
              </label>
              <div className="relative">
                <Input
                  id="tfa-action-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={actionPassword}
                  onChange={(e) => setActionPassword(e.target.value)}
                  placeholder="Uw huidige wachtwoord"
                  className="pr-10"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  aria-label={showPassword ? "Wachtwoord verbergen" : "Wachtwoord tonen"}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="tfa-action-code" className="text-xs font-semibold text-foreground">
                {actionDialog === "disable"
                  ? "6-cijferige Google Authenticator code (of herstelcode)"
                  : "6-cijferige Google Authenticator code"}
              </label>
              <Input
                id="tfa-action-code"
                type="text"
                autoComplete="one-time-code"
                value={actionCode}
                onChange={(e) => setActionCode(e.target.value)}
                placeholder={actionDialog === "disable" ? "123456 of ABCD-EFGH" : "123456"}
                className="font-mono tracking-widest"
                required
              />
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={closeActionDialog} disabled={submittingAction}>
                Annuleren
              </Button>
              <Button
                type="submit"
                variant={actionDialog === "disable" ? "destructive" : "default"}
                disabled={submittingAction}
              >
                {submittingAction ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    Bezig...
                  </>
                ) : actionDialog === "disable" ? (
                  <>
                    <Lock className="w-4 h-4 mr-2" />
                    Uitschakelen
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4 mr-2" />
                    Codes genereren
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <section className="bg-card rounded-2xl p-6 sm:p-8 border border-border">
      {content}
    </section>
  );
}
