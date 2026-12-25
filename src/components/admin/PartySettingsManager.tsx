import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Palette,
  Mail,
  Landmark,
  MapPin,
  FileText,
  ShieldCheck,
  Upload,
  RotateCcw,
  Save,
  Send,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Copy,
  Search,
  Lock,
  Loader2,
  Trash2,
  Building2,
  Image as ImageIcon,
  Sparkles,
  AlertTriangle,
  ExternalLink,
  Calendar,
  Users,
  Square,
  Terminal,
} from "lucide-react";
import { OtherPartiesProgramsManager } from "@/components/admin/OtherPartiesProgramsManager";
import { NotubizSpeakersConfigurator } from "@/components/admin/NotubizSpeakersConfigurator";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  usePartySettings,
  getContrastRatio,
  DEFAULT_HEX_PRIMARY,
  DEFAULT_HEX_ACCENT,
  type PublicPartySettings,
  type MapPresetId,
  type CouncilProviderId,
  type ProvinceProviderId,
} from "@/context/PartySettingsContext";
import { useAuth } from "@/context/AuthContext";
import { safeJson } from "@/lib/api";

interface MaskedPartySecretsStatus {
  smtpConfigured: boolean;
  smtpSource: "vault" | "env" | "none";
  smtpHost: string;
  smtpPort: string;
  smtpSecure: boolean;
  smtpUser: string;
  smtpFrom: string;
  hasSmtpPass: boolean;
  smtpPassHint: string;
  stripeConfigured: boolean;
  stripeSource: "vault" | "env" | "none";
  hasStripeSecretKey: boolean;
  stripeSecretKeyHint: string;
  hasStripeWebhookSecret: boolean;
  stripeWebhookSecretHint: string;
  updatedAt?: string;
  updatedBy?: string;
}

interface AuditEntry {
  id: string;
  timestamp: string;
  actorUsername: string;
  action: string;
  changedFields?: string[];
  ip?: string;
}

interface AdminWijkRow {
  slug: string;
  naam: string;
  type?: string;
  gemeente?: string;
  keywords?: string[];
  councilTopicCount?: number;
}

interface ProvinceSyncStatusSnapshot {
  isRunning: boolean;
  isPaused?: boolean;
  provider?: string;
  provinceName?: string;
  municipalityName?: string;
  currentYear: number | null;
  totalYears: number[];
  totalMeetingsFound: number;
  processedMeetings: number;
  totalDocumentsFound: number;
  scannedDocuments: number;
  savedDocuments: number;
  excludedDocuments: number;
  localCount?: number;
  steenwijkerlandCount: number;
  provinciebreedCount: number;
  externCount: number;
  wijkLinksCreated?: number;
  currentAction: string;
  logs: Array<{ timestamp: string; message: string; level: "info" | "success" | "warn" | "error" }>;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

type SectionTab = "branding" | "finance" | "smtp" | "map" | "council" | "otherParties";

interface PartySettingsManagerProps {
  token: string;
}

export const PartySettingsManager: React.FC<PartySettingsManagerProps> = ({ token }) => {
  const { refreshPartySettings } = usePartySettings();
  const { user } = useAuth();

  const [activeSection, setActiveSection] = useState<SectionTab>("branding");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Server state
  const [form, setForm] = useState<PublicPartySettings | null>(null);
  const [defaults, setDefaults] = useState<PublicPartySettings | null>(null);
  const [secrets, setSecrets] = useState<MaskedPartySecretsStatus | null>(null);
  const [wijkenCount, setWijkenCount] = useState(0);
  const [councilTopicsCount, setCouncilTopicsCount] = useState(0);
  const [recentAudit, setRecentAudit] = useState<AuditEntry[]>([]);

  // Sensitive write-only form states
  const [donationIban, setDonationIban] = useState("");
  const [donationAccountHolder, setDonationAccountHolder] = useState("");
  const [donationDescription, setDonationDescription] = useState("");
  const [stripePublishableKey, setStripePublishableKey] = useState("");
  const [stripeSecretKey, setStripeSecretKey] = useState("");
  const [stripeWebhookSecret, setStripeWebhookSecret] = useState("");

  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [testEmailTarget, setTestEmailTarget] = useState("");

  // Action loading flags
  const [savingBranding, setSavingBranding] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState<string | null>(null);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [applyingPreset, setApplyingPreset] = useState(false);
  const [redistributing, setRedistributing] = useState(false);
  const [testingNotubiz, setTestingNotubiz] = useState(false);
  const [syncingNotubiz, setSyncingNotubiz] = useState(false);
  const [notubizTestResult, setNotubizTestResult] = useState<{
    ok: boolean;
    message: string;
    organisationId?: string;
    organisationName?: string;
    portalUrl?: string;
    eventCount?: number;
    sampleMeetings?: Array<{ id: string; title: string; date: string; type?: string }>;
  } | null>(null);
  const [notubizDaysBack, setNotubizDaysBack] = useState<number>(365);
  const [notubizSyncSummary, setNotubizSyncSummary] = useState<{
    municipalityName: string;
    meetingsFound: number;
    subMeetingsScraped: number;
    topicsAdded: number;
    topicsUpdated: number;
    documentsFound: number;
    wijkTopicsMatched: number;
    wijkLinksCreated?: number;
    dossiersDocsAdded?: number;
    dossiersWijkenUpgraded?: number;
    daysBack?: number;
    syncedAt: string;
  } | null>(null);

  // Provincial scraper test & sync state
  const [testingProvince, setTestingProvince] = useState(false);
  const [startingProvinceSync, setStartingProvinceSync] = useState(false);
  const [cancellingProvinceSync, setCancellingProvinceSync] = useState(false);
  const [redistributingProvince, setRedistributingProvince] = useState(false);
  const [provinceOrgansText, setProvinceOrgansText] = useState("");
  const [provinceIncludeText, setProvinceIncludeText] = useState("");
  const [provinceExcludeText, setProvinceExcludeText] = useState("");
  const [provinceTestResult, setProvinceTestResult] = useState<{
    ok: boolean;
    message: string;
    sampleMeetings?: Array<{ title: string; date: string; url: string }>;
  } | null>(null);
  const [provinceSyncStatus, setProvinceSyncStatus] = useState<ProvinceSyncStatusSnapshot | null>(null);
  const [provinceArchiveTotal, setProvinceArchiveTotal] = useState<number | null>(null);
  const [refreshingProvinceStatus, setRefreshingProvinceStatus] = useState(false);

  // Step-up auth modal for sensitive updates & clean starter reset
  const [stepUpOpen, setStepUpOpen] = useState(false);
  const [stepUpMode, setStepUpMode] = useState<"sensitive" | "reset-starter">("sensitive");
  const [stepUpPayload, setStepUpPayload] = useState<Record<string, unknown> | null>(null);
  const [stepUpTitle, setStepUpTitle] = useState("Bevestig wijziging");
  const [stepUpDescription, setStepUpDescription] = useState(
    "Voor wijzigingen aan IBAN, Stripe-sleutels of SMTP-gegevens is een extra beveiligingsbevestiging vereist."
  );
  const [currentPassword, setCurrentPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [stepUpNeedsTotp, setStepUpNeedsTotp] = useState(Boolean(user?.twoFactorEnabled));
  const [savingSensitive, setSavingSensitive] = useState(false);

  // Wijken & keywords editor state
  const [wijkenList, setWijkenList] = useState<AdminWijkRow[]>([]);
  const [wijkFilter, setWijkFilter] = useState("");
  const [editingWijkSlug, setEditingWijkSlug] = useState<string | null>(null);
  const [editingKeywordsText, setEditingKeywordsText] = useState("");
  const [savingWijkKeywords, setSavingWijkKeywords] = useState(false);

  const authHeaders = useMemo(
    () => ({
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    }),
    [token]
  );

  const fetchWijkenList = useCallback(async () => {
    try {
      const res = await fetch("/api/wijken");
      if (!res.ok) return;
      const data = await safeJson<AdminWijkRow[]>(res, []);
      if (Array.isArray(data)) {
        setWijkenList(data);
        setWijkenCount(data.length);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const fetchProvinceSyncStatus = useCallback(
    async (withDocumentsCount = false) => {
      try {
        const res = await fetch("/api/council/province/sync-status", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const data = await safeJson<any>(res, {});
          if (data?.status) {
            setProvinceSyncStatus(data.status as ProvinceSyncStatusSnapshot);
          }
        }
        if (withDocumentsCount) {
          const docRes = await fetch("/api/council/province/documents", {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (docRes.ok) {
            const docData = await safeJson<any>(docRes, {});
            if (typeof docData?.total === "number") {
              setProvinceArchiveTotal(docData.total);
            } else if (Array.isArray(docData?.documents)) {
              setProvinceArchiveTotal(docData.documents.length);
            }
          }
        }
      } catch {
        // non-fatal
      }
    },
    [token]
  );

  useEffect(() => {
    if (activeSection !== "council" || !form || form.provinceProvider === "disabled") return;
    void fetchProvinceSyncStatus(true);
  }, [activeSection, form?.provinceProvider, fetchProvinceSyncStatus]);

  useEffect(() => {
    if (activeSection !== "council") return;
    if (!provinceSyncStatus?.isRunning && !startingProvinceSync) return;
    const timer = window.setInterval(() => {
      void fetchProvinceSyncStatus(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activeSection, provinceSyncStatus?.isRunning, startingProvinceSync, fetchProvinceSyncStatus]);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/admin/party-settings", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Kon partij-instellingen niet laden.");
      }
      const s: PublicPartySettings = data.settings;
      setForm(s);
      setDefaults(data.defaults || null);
      setSecrets(data.secrets || null);
      setWijkenCount(Number(data.wijkenCount || 0));
      setCouncilTopicsCount(Number(data.councilTopicsCount || 0));
      setRecentAudit(Array.isArray(data.recentAudit) ? data.recentAudit : []);

      setDonationIban(s.donationIban || "");
      setDonationAccountHolder(s.donationAccountHolder || "");
      setDonationDescription(s.donationDescription || "");
      setStripePublishableKey(s.stripePublishableKey || "");
      setStripeSecretKey("");
      setStripeWebhookSecret("");
      setProvinceOrgansText(Array.isArray(s.provinceOrgans) ? s.provinceOrgans.join(", ") : "");
      setProvinceIncludeText(Array.isArray(s.provinceIncludeKeywords) ? s.provinceIncludeKeywords.join(", ") : "");
      setProvinceExcludeText(Array.isArray(s.provinceExcludeKeywords) ? s.provinceExcludeKeywords.join(", ") : "");

      if (data.secrets) {
        setSmtpHost(data.secrets.smtpHost || "");
        setSmtpPort(data.secrets.smtpPort || "587");
        setSmtpSecure(Boolean(data.secrets.smtpSecure));
        setSmtpUser(data.secrets.smtpUser || "");
        setSmtpFrom(data.secrets.smtpFrom || "");
        setSmtpPass("");
      }
      setTestEmailTarget(user?.email || s.contactEmail || "");
    } catch (err: any) {
      setLoadError(err?.message || "Onbekende fout bij laden.");
    } finally {
      setLoading(false);
    }
  }, [token, user?.email]);

  useEffect(() => {
    void loadSettings();
    void fetchWijkenList();
  }, [loadSettings, fetchWijkenList]);

  useEffect(() => {
    setStepUpNeedsTotp(Boolean(user?.twoFactorEnabled));
  }, [user?.twoFactorEnabled]);

  const handleSaveBranding = async (overridePatch?: Partial<PublicPartySettings>) => {
    if (!form) return;
    setSavingBranding(true);
    try {
      const splitList = (txt: string) =>
        txt
          .split(/[,;\n]+/)
          .map((x) => x.trim())
          .filter((x) => x.length >= 2);
      const baseWithProvinceArrays: PublicPartySettings = {
        ...form,
        provinceOrgans: splitList(provinceOrgansText),
        provinceIncludeKeywords: splitList(provinceIncludeText),
        provinceExcludeKeywords: splitList(provinceExcludeText),
      };
      const payload = overridePatch
        ? { ...baseWithProvinceArrays, ...overridePatch }
        : baseWithProvinceArrays;
      const res = await fetch("/api/admin/party-settings/branding", {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Opslaan mislukt.");
      }
      setForm(data.settings);
      await refreshPartySettings();
      toast.success(data.message || "Partij-instellingen opgeslagen.");
      void loadSettings();
    } catch (err: any) {
      toast.error(err?.message || "Fout bij opslaan.");
    } finally {
      setSavingBranding(false);
    }
  };

  const handleLogoUpload = async (variant: "primary" | "dark" | "favicon" | "hero", file: File | null) => {
    if (!file) return;
    setUploadingLogo(variant);
    try {
      const fd = new FormData();
      fd.append("logo", file);
      fd.append("variant", variant);
      const res = await fetch("/api/admin/party-settings/logo", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Uploaden mislukt.");
      }
      setForm(data.settings);
      await refreshPartySettings();
      toast.success(
        variant === "hero"
          ? "Hero-achtergrondfoto succesvol geüpload."
          : "Logo succesvol geüpload en geactiveerd."
      );
    } catch (err: any) {
      toast.error(err?.message || "Fout bij uploaden van afbeelding.");
    } finally {
      setUploadingLogo(null);
    }
  };

  const openStepUpConfirmation = (
    title: string,
    payload: Record<string, unknown>,
    mode: "sensitive" | "reset-starter" = "sensitive",
    description?: string
  ) => {
    setStepUpMode(mode);
    setStepUpTitle(title);
    setStepUpDescription(
      description ||
        "Voor wijzigingen aan IBAN, Stripe-sleutels of SMTP-gegevens is een extra beveiligingsbevestiging vereist."
    );
    setStepUpPayload(payload);
    setCurrentPassword("");
    setTotpCode("");
    setStepUpOpen(true);
  };

  const handleConfirmStepUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stepUpPayload || !currentPassword.trim()) {
      toast.error("Vul uw huidige beheerderswachtwoord in.");
      return;
    }
    setSavingSensitive(true);
    try {
      const endpoint =
        stepUpMode === "reset-starter"
          ? "/api/admin/party-settings/reset-starter-content"
          : "/api/admin/party-settings/sensitive";
      const method = stepUpMode === "reset-starter" ? "POST" : "PUT";

      const res = await fetch(endpoint, {
        method,
        headers: authHeaders,
        body: JSON.stringify({
          ...stepUpPayload,
          currentPassword,
          totpCode: totpCode.trim() || undefined,
        }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        if (data?.requiresTwoFactor) {
          setStepUpNeedsTotp(true);
        }
        throw new Error(data?.error || "Bevestiging mislukt.");
      }
      setStepUpOpen(false);
      setCurrentPassword("");
      setTotpCode("");
      if (stepUpMode === "sensitive") {
        setStripeSecretKey("");
        setStripeWebhookSecret("");
        setSmtpPass("");
      }
      if (data.settings) setForm(data.settings);
      if (data.secrets) setSecrets(data.secrets);
      await refreshPartySettings();
      await fetchWijkenList();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("party-wijken-updated"));
      }
      toast.success(
        data.message ||
          (stepUpMode === "reset-starter"
            ? "Website teruggezet naar schone start voor een nieuwe partij."
            : "Gevoelige instellingen veilig opgeslagen in de kluis.")
      );
      void loadSettings();
    } catch (err: any) {
      toast.error(err?.message || "Actie mislukt.");
    } finally {
      setSavingSensitive(false);
    }
  };

  const handleSendTestEmail = async () => {
    if (!testEmailTarget.trim()) {
      toast.error("Vul een e-mailadres in voor de testmail.");
      return;
    }
    setSendingTestEmail(true);
    try {
      const res = await fetch("/api/admin/party-settings/test-smtp", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ email: testEmailTarget.trim() }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Testmail verzenden mislukt.");
      }
      toast.success(data.message || `Testmail verzonden naar ${testEmailTarget}.`);
    } catch (err: any) {
      toast.error(err?.message || "SMTP test mislukt.");
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleApplyMapPreset = async (preset: "hoogeveen" | "steenwijkerland", mode: "replace" | "merge") => {
    setApplyingPreset(true);
    try {
      const res = await fetch("/api/admin/party-settings/apply-map-preset", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ preset, mode }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Kon kaart-preset niet laden.");
      }
      if (data.settings) setForm(data.settings);
      await refreshPartySettings();
      await fetchWijkenList();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("party-wijken-updated"));
      }
      toast.success(data.message || "Buurtkaart en wijken bijgewerkt.");
      void loadSettings();
    } catch (err: any) {
      toast.error(err?.message || "Fout bij laden kaart-preset.");
    } finally {
      setApplyingPreset(false);
    }
  };

  const handleRedistributeWijken = async () => {
    setRedistributing(true);
    try {
      const res = await fetch("/api/admin/party-settings/redistribute-wijken", {
        method: "POST",
        headers: authHeaders,
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Herverdelen mislukt.");
      }
      toast.success(data.message || "Raadsstukken opnieuw verdeeld over wijken.");
      await fetchWijkenList();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("party-wijken-updated"));
      }
    } catch (err: any) {
      toast.error(err?.message || "Fout bij herverdelen.");
    } finally {
      setRedistributing(false);
    }
  };

  const handleSaveWijkKeywords = async (slug: string) => {
    setSavingWijkKeywords(true);
    try {
      const res = await fetch(`/api/admin/party-settings/wijk-keywords/${encodeURIComponent(slug)}`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ keywords: editingKeywordsText }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Opslaan trefwoorden mislukt.");
      }
      toast.success("Trefwoorden opgeslagen en raadsstukken direct herverdeeld.");
      setEditingWijkSlug(null);
      await fetchWijkenList();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("party-wijken-updated"));
      }
    } catch (err: any) {
      toast.error(err?.message || "Fout bij opslaan trefwoorden.");
    } finally {
      setSavingWijkKeywords(false);
    }
  };

  const handleLookupOrTestNotubiz = async (
    lookupOnly: boolean,
    overrideParams?: { municipalityName?: string; organisationId?: string; portalUrl?: string }
  ) => {
    if (!form) return;
    setTestingNotubiz(true);
    setNotubizTestResult(null);
    try {
      const targetMuni = overrideParams?.municipalityName ?? (form.notubizMunicipalityName || form.municipalityName || "Gemeente Hoogeveen");
      const targetOrgId = lookupOnly ? "" : (overrideParams?.organisationId ?? form.notubizOrganisationId);
      const targetPortal = overrideParams?.portalUrl ?? form.notubizPortalUrl;

      const res = await fetch("/api/admin/party-settings/test-notubiz", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          municipalityName: targetMuni,
          organisationId: targetOrgId,
          portalUrl: targetPortal,
          lookupOnly,
        }),
      });
      const data = await safeJson<any>(res, {});
      if (lookupOnly) {
        const foundId = data?.organisationId || data?.found?.id;
        const foundName = data?.organisationName || data?.found?.name;
        const foundPortal = data?.portalUrl || data?.found?.portalUrl;
        if (foundId) {
          setForm((prev) =>
            prev
              ? {
                  ...prev,
                  notubizOrganisationId: String(foundId),
                  notubizMunicipalityName: foundName || prev.notubizMunicipalityName,
                  ...(foundPortal ? { notubizPortalUrl: foundPortal } : {}),
                }
              : prev
          );
          setNotubizTestResult({
            ok: true,
            organisationId: String(foundId),
            organisationName: foundName,
            portalUrl: foundPortal,
            message: `Organisatie gevonden: ${foundName} (ID ${foundId}). Klik op Opslaan om deze koppeling vast te leggen.`,
          });
        } else {
          setNotubizTestResult({
            ok: false,
            message: "Geen NotuBiz-organisatie gevonden voor deze gemeentenaam. Controleer de spelling of vul het ID handmatig in (bijv. 572 voor Gemeente Hoogeveen).",
          });
        }
      } else {
        setNotubizTestResult({
          ok: Boolean(data?.ok),
          organisationId: data?.organisationId,
          organisationName: data?.organisationName || data?.municipalityName,
          portalUrl: data?.portalUrl,
          eventCount: data?.eventCount ?? data?.meetingsPreviewCount,
          sampleMeetings: Array.isArray(data?.sampleMeetings) ? data.sampleMeetings : [],
          message:
            data?.message ||
            data?.error ||
            (data?.ok ? "Verbinding met NotuBiz geslaagd." : "Verbinding met NotuBiz mislukt."),
        });
        if (data?.ok && data?.organisationId && !form.notubizOrganisationId) {
          setForm((prev) =>
            prev
              ? {
                  ...prev,
                  notubizOrganisationId: String(data.organisationId),
                  ...(data.portalUrl && !prev.notubizPortalUrl ? { notubizPortalUrl: data.portalUrl } : {}),
                }
              : prev
          );
        }
      }
    } catch (err: any) {
      setNotubizTestResult({
        ok: false,
        message: err?.message || "Netwerkfout bij testen van NotuBiz.",
      });
    } finally {
      setTestingNotubiz(false);
    }
  };

  const handleSyncNotubizNow = async (overrideParams?: {
    organisationId?: string;
    municipalityName?: string;
    portalUrl?: string;
    daysBack?: number;
  }) => {
    if (!form) return;
    setSyncingNotubiz(true);
    setNotubizSyncSummary(null);
    const chosenDaysBack = overrideParams?.daysBack ?? notubizDaysBack;
    try {
      const res = await fetch("/api/admin/party-settings/sync-notubiz", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          organisationId: overrideParams?.organisationId || form.notubizOrganisationId || undefined,
          municipalityName: overrideParams?.municipalityName || form.notubizMunicipalityName || form.municipalityName || undefined,
          portalUrl: overrideParams?.portalUrl || form.notubizPortalUrl || undefined,
          daysBack: chosenDaysBack,
          maxMeetings: chosenDaysBack > 180 ? 150 : 20,
          downloadPdfs: chosenDaysBack <= 180,
        }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) {
        throw new Error(data?.error || "Synchronisatie mislukt.");
      }
      if (data.summary) {
        setNotubizSyncSummary(data.summary);
      }
      toast.success(data.message || "NotuBiz synchronisatie voltooid.");
      await loadSettings();
      await fetchWijkenList();
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("party-wijken-updated"));
      }
    } catch (err: any) {
      toast.error(err?.message || "Fout bij NotuBiz synchronisatie.");
    } finally {
      setSyncingNotubiz(false);
    }
  };

  const handleApplyHoogeveenNotubizPreset = async () => {
    if (!form) return;
    const presetPatch: Partial<PublicPartySettings> = {
      councilProvider: "notubiz",
      notubizMunicipalityName: "Gemeente Hoogeveen",
      notubizOrganisationId: "572",
      notubizPortalUrl: "https://hoogeveen.raadsinformatie.nl",
      provinceProvider: "drenthe_go",
      provinceName: "Drenthe",
      provincePortalUrl: "https://www.drentsparlement.nl",
      provinceOrgans: ["Provinciale-Staten-PS", "Statencommissie"],
      provinceIncludeGeneric: true,
      provinceAutoDistributeWijken: true,
      autoSyncEnabled: true,
    };
    setProvinceOrgansText("Provinciale-Staten-PS, Statencommissie");
    setForm({ ...form, ...presetPatch });
    await handleSaveBranding(presetPatch);
    await handleLookupOrTestNotubiz(false, {
      municipalityName: "Gemeente Hoogeveen",
      organisationId: "572",
      portalUrl: "https://hoogeveen.raadsinformatie.nl",
    });
  };

  const handleTestProvince = async () => {
    if (!form) return;
    setTestingProvince(true);
    setProvinceTestResult(null);
    try {
      const res = await fetch("/api/admin/party-settings/test-province", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          provinceProvider: form.provinceProvider,
          provincePortalUrl: form.provincePortalUrl,
          provinceOrgans: provinceOrgansText,
        }),
      });
      const data = await safeJson<any>(res, {});
      const ok = Boolean(res.ok && data.ok);
      setProvinceTestResult({
        ok,
        message: data.message || data.error || (ok ? "Verbinding geslaagd!" : "Verbinding mislukt."),
        sampleMeetings: Array.isArray(data.sampleMeetings) ? data.sampleMeetings : [],
      });
      if (ok) toast.success(data.message || "Provinciale verbinding geslaagd!");
      else toast.error(data.message || data.error || "Provinciale verbinding mislukt.");
    } catch (err: any) {
      toast.error(err?.message || "Fout bij testen van provinciaal portaal.");
    } finally {
      setTestingProvince(false);
    }
  };

  const handleStartProvinceSync = async () => {
    if (!form) return;
    setStartingProvinceSync(true);
    try {
      await handleSaveBranding();
      const res = await fetch("/api/council/province/start-sync", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          years: [new Date().getFullYear(), new Date().getFullYear() - 1],
          forceRescan: false,
        }),
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) throw new Error(data?.error || "Kon provinciale sync niet starten.");
      toast.success(data.message || `Synchronisatie Provincie ${form.provinceName} gestart!`);
      await fetchProvinceSyncStatus(true);
    } catch (err: any) {
      toast.error(err?.message || "Fout bij starten provinciale sync.");
    } finally {
      setStartingProvinceSync(false);
    }
  };

  const handleCancelProvinceSync = async () => {
    setCancellingProvinceSync(true);
    try {
      const res = await fetch("/api/council/province/cancel-sync", {
        method: "POST",
        headers: authHeaders,
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) throw new Error(data?.error || "Kon provinciale sync niet stoppen.");
      toast.info(data.message || "Provinciale synchronisatie wordt gestopt...");
      await fetchProvinceSyncStatus(true);
    } catch (err: any) {
      toast.error(err?.message || "Fout bij stoppen provinciale sync.");
    } finally {
      setCancellingProvinceSync(false);
    }
  };

  const handleRedistributeProvinceWijken = async () => {
    setRedistributingProvince(true);
    try {
      const res = await fetch("/api/council/province/redistribute-wijken", {
        method: "POST",
        headers: authHeaders,
      });
      const data = await safeJson<any>(res, {});
      if (!res.ok) throw new Error(data?.error || "Kon provinciale stukken niet verdelen.");
      toast.success(data.message || "Provinciale stukken opnieuw verdeeld over wijken & kernen.");
      await Promise.all([fetchWijkenList(), fetchProvinceSyncStatus(true)]);
    } catch (err: any) {
      toast.error(err?.message || "Fout bij verdelen over wijken.");
    } finally {
      setRedistributingProvince(false);
    }
  };

  const filteredWijken = useMemo(() => {
    const q = wijkFilter.trim().toLowerCase();
    if (!q) return wijkenList;
    return wijkenList.filter(
      (w) =>
        w.naam.toLowerCase().includes(q) ||
        w.slug.toLowerCase().includes(q) ||
        (w.keywords || []).some((k) => k.toLowerCase().includes(q))
    );
  }, [wijkenList, wijkFilter]);

  const primaryWhiteContrast = form ? getContrastRatio(form.primaryColor || DEFAULT_HEX_PRIMARY, "#FFFFFF") : 12;
  const accentDarkContrast = form ? getContrastRatio(form.accentColor || DEFAULT_HEX_ACCENT, "#0F172A") : 10;
  const webhookUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/stripe/webhook` : "/api/stripe/webhook";

  if (loading) {
    return (
      <div className="bg-card border border-border rounded-xl p-10 flex items-center justify-center gap-3 text-sm text-muted-foreground">
        <Loader2 className="w-5 h-5 animate-spin text-accent" />
        <span>Partij-instellingen laden...</span>
      </div>
    );
  }

  if (loadError || !form) {
    return (
      <div className="bg-card border border-border rounded-xl p-8 text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-destructive mx-auto" />
        <p className="text-sm text-foreground font-medium">{loadError || "Instellingen konden niet worden geladen."}</p>
        <Button variant="outline" size="sm" onClick={() => void loadSettings()}>
          Opnieuw proberen
        </Button>
      </div>
    );
  }

  const navTabs: Array<{ id: SectionTab; label: string; icon: React.ReactNode }> = [
    { id: "branding", label: "Huisstijl & Logo", icon: <Palette className="w-4 h-4" /> },
    { id: "finance", label: "Contact, IBAN & Stripe", icon: <Landmark className="w-4 h-4" /> },
    { id: "smtp", label: "E-mail & SMTP", icon: <Mail className="w-4 h-4" /> },
    { id: "map", label: "Buurtkaart & Wijken", icon: <MapPin className="w-4 h-4" /> },
    { id: "council", label: "Raadsinformatie (NotuBiz / iBabs)", icon: <Building2 className="w-4 h-4" /> },
    { id: "otherParties", label: "Raadsfracties & Programma's", icon: <Users className="w-4 h-4" /> },
  ];

  return (
    <div className="bg-card border border-border rounded-xl overflow-hidden">
      {/* Header strip */}
      <div className="px-6 py-5 border-b border-border flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl text-foreground">Partij-instellingen</h2>
          <p className="text-sm text-muted-foreground mt-0.5">
            Beheer huisstijl, logo, betaalgegevens, e-mailserver, buurtkaart en raadsinformatiesysteem voor{" "}
            <strong className="text-foreground">{form.partyName}</strong>.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-6 text-xs text-muted-foreground">
          <div>
            <div className="uppercase tracking-wider text-[10px]">Actieve kaart</div>
            <div className="font-semibold text-foreground capitalize mt-0.5">{form.mapPreset}</div>
          </div>
          <div>
            <div className="uppercase tracking-wider text-[10px]">Wijken & kernen</div>
            <div className="font-semibold text-foreground tabular-nums mt-0.5">{wijkenCount}</div>
          </div>
          <div>
            <div className="uppercase tracking-wider text-[10px]">Raadsonderwerpen</div>
            <div className="font-semibold text-foreground tabular-nums mt-0.5">{councilTopicsCount}</div>
          </div>
          <div>
            <div className="uppercase tracking-wider text-[10px]">Raadsbron</div>
            <div className="font-semibold text-foreground uppercase mt-0.5">{form.councilProvider}</div>
          </div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="px-6 border-b border-border flex items-center gap-1 overflow-x-auto bg-muted/20">
        {navTabs.map((tab) => {
          const active = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSection(tab.id)}
              className={`px-3.5 py-3 text-xs font-semibold flex items-center gap-2 border-b-2 whitespace-nowrap transition-colors ${
                active
                  ? "border-accent text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Content area */}
      <div className="p-6 space-y-8">
        {/* ================= 1. HUISSTIJL & LOGO ================= */}
        {activeSection === "branding" && (
          <div className="space-y-8">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Partijnaam</label>
                <Input
                  value={form.partyName}
                  onChange={(e) => setForm({ ...form, partyName: e.target.value })}
                  placeholder="Bijv. Echt Hoogeveen"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Afkorting / korte naam</label>
                <Input
                  value={form.partyShortName}
                  onChange={(e) => setForm({ ...form, partyShortName: e.target.value })}
                  placeholder="Bijv. EH of OSL"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Gemeentenaam</label>
                <Input
                  value={form.municipalityName}
                  onChange={(e) => setForm({ ...form, municipalityName: e.target.value })}
                  placeholder="Bijv. Hoogeveen"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">2FA Authenticator naam</label>
                <Input
                  value={form.twoFactorIssuer}
                  onChange={(e) => setForm({ ...form, twoFactorIssuer: e.target.value })}
                  placeholder="Naam in Google Authenticator"
                />
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <label className="text-xs font-semibold text-foreground">Slogan / ondertitel</label>
                <Input
                  value={form.slogan}
                  onChange={(e) => setForm({ ...form, slogan: e.target.value })}
                  placeholder="Bijv. Dichtbij de inwoner van Hoogeveen"
                />
              </div>
              <div className="space-y-1.5 md:col-span-2">
                <label className="text-xs font-semibold text-foreground">Portaal-ondertitel (e-mails & inloggen)</label>
                <Input
                  value={form.portalSubtitle}
                  onChange={(e) => setForm({ ...form, portalSubtitle: e.target.value })}
                  placeholder="Bijv. Ledenportaal Echt Hoogeveen"
                />
              </div>
            </div>

            {/* Logo uploads */}
            <div className="pt-6 border-t border-border space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Logo&apos;s & Favicon</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Upload PNG, JPG of WebP (max. 5 MB). Zonder eigen upload wordt het standaardlogo getoond.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    variant: "primary" as const,
                    label: "Hoofdlogo (lichte achtergrond)",
                    url: form.logoUrl,
                    clearKey: "clearLogo",
                  },
                  {
                    variant: "dark" as const,
                    label: "Logo voor donkere modus (optioneel)",
                    url: form.logoDarkUrl,
                    clearKey: "clearLogoDark",
                  },
                  {
                    variant: "favicon" as const,
                    label: "Favicon (browser-tabblad)",
                    url: form.faviconUrl,
                    clearKey: null,
                  },
                ].map((slot) => (
                  <div
                    key={slot.variant}
                    className="border border-border rounded-lg p-4 flex flex-col justify-between gap-3 bg-muted/15"
                  >
                    <div className="text-xs font-semibold text-foreground">{slot.label}</div>
                    <div className="h-20 rounded border border-dashed border-border bg-background/60 flex items-center justify-center p-2 overflow-hidden">
                      {slot.url ? (
                        <img
                          src={slot.url}
                          alt={slot.label}
                          className="max-h-16 max-w-full object-contain"
                        />
                      ) : (
                        <span className="text-[11px] text-muted-foreground">Standaard actief</span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md border border-border bg-background hover:bg-muted text-xs font-medium cursor-pointer transition-colors">
                        {uploadingLogo === slot.variant ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>Uploaden</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          disabled={uploadingLogo !== null}
                          onChange={(e) => {
                            const f = e.target.files?.[0] || null;
                            void handleLogoUpload(slot.variant, f);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      {slot.url && slot.clearKey && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-destructive hover:text-destructive"
                          onClick={() =>
                            void handleSaveBranding({ [slot.clearKey!]: true } as any)
                          }
                          title="Logo verwijderen en standaard herstellen"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Color pickers */}
            <div className="pt-6 border-t border-border space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">Huisstijlkleuren</h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Kies vrij de primaire partijkleur en accentkleur. De hele website en nieuwsbrief passen zich direct aan.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs gap-1.5"
                  onClick={() =>
                    setForm({
                      ...form,
                      primaryColor: defaults?.primaryColor || DEFAULT_HEX_PRIMARY,
                      accentColor: defaults?.accentColor || DEFAULT_HEX_ACCENT,
                    })
                  }
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Herstel standaardkleuren
                </Button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="border border-border rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-foreground">Primaire partijkleur</label>
                    <span
                      className={`text-[11px] font-medium tabular-nums ${
                        primaryWhiteContrast >= 4.5 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      Contrast wit: {primaryWhiteContrast}:1 {primaryWhiteContrast >= 4.5 ? "(WCAG AA)" : "(let op leesbaarheid)"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      aria-label="Primaire partijkleur kiezen"
                      value={/^#[0-9a-fA-F]{6}$/.test(form.primaryColor) ? form.primaryColor : DEFAULT_HEX_PRIMARY}
                      onChange={(e) => setForm({ ...form, primaryColor: e.target.value.toUpperCase() })}
                      className="h-10 w-14 rounded border border-border cursor-pointer bg-transparent p-0.5"
                    />
                    <Input
                      value={form.primaryColor}
                      onChange={(e) => setForm({ ...form, primaryColor: e.target.value.toUpperCase() })}
                      placeholder="#143627"
                      className="font-mono uppercase"
                    />
                  </div>
                </div>

                <div className="border border-border rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-foreground">Accentkleur (knoppen, kaart, lijnen)</label>
                    <span
                      className={`text-[11px] font-medium tabular-nums ${
                        accentDarkContrast >= 4.5 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      Contrast donker: {accentDarkContrast}:1 {accentDarkContrast >= 4.5 ? "(WCAG AA)" : "(let op leesbaarheid)"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      aria-label="Accentkleur kiezen"
                      value={/^#[0-9a-fA-F]{6}$/.test(form.accentColor) ? form.accentColor : DEFAULT_HEX_ACCENT}
                      onChange={(e) => setForm({ ...form, accentColor: e.target.value.toUpperCase() })}
                      className="h-10 w-14 rounded border border-border cursor-pointer bg-transparent p-0.5"
                    />
                    <Input
                      value={form.accentColor}
                      onChange={(e) => setForm({ ...form, accentColor: e.target.value.toUpperCase() })}
                      placeholder="#EAB308"
                      className="font-mono uppercase"
                    />
                  </div>
                </div>
              </div>

              {/* Live miniature preview strip */}
              <div
                className="rounded-lg p-4 border border-border flex flex-wrap items-center justify-between gap-3"
                style={{ backgroundColor: form.primaryColor }}
              >
                <div className="text-white">
                  <div className="font-display text-lg font-bold leading-tight">{form.partyName}</div>
                  <div className="text-xs opacity-85">{form.slogan}</div>
                </div>
                <span
                  className="px-3.5 py-1.5 rounded-md text-xs font-bold"
                  style={{
                    backgroundColor: form.accentColor,
                    color: accentDarkContrast >= 4.5 ? "#0F172A" : "#FFFFFF",
                  }}
                >
                  Voorbeeld knopkleur
                </span>
              </div>
            </div>

            {/* Hero-sectie op startpagina */}
            <div className="pt-6 border-t border-border space-y-5">
              <div>
                <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-accent" />
                  Hero-sectie op de startpagina
                </h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Pas alle teksten, kerncijfers en achtergrondfoto van het grote openingsblok op de homepagina aan.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-xs font-semibold text-foreground">Bovenregel (badge)</label>
                  <Input
                    value={form.heroBadgeText || ""}
                    onChange={(e) => setForm({ ...form, heroBadgeText: e.target.value })}
                    placeholder={`In de Gemeenteraad — ${form.municipalityName || "Hoogeveen"}`}
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Hoofdkop regel 1</label>
                  <Input
                    value={form.heroHeadlineLine1 || ""}
                    onChange={(e) => setForm({ ...form, heroHeadlineLine1: e.target.value })}
                    placeholder="Meer inspraak"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Hoofdkop regel 2</label>
                  <Input
                    value={form.heroHeadlineLine2 || ""}
                    onChange={(e) => setForm({ ...form, heroHeadlineLine2: e.target.value })}
                    placeholder="Meer vrijheid"
                  />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-xs font-semibold text-foreground">Hoofdkop regel 3 (accentkleur)</label>
                  <Input
                    value={form.heroHeadlineLine3 || ""}
                    onChange={(e) => setForm({ ...form, heroHeadlineLine3: e.target.value })}
                    placeholder={form.partyName || "Echt Hoogeveen"}
                  />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-xs font-semibold text-foreground">Introductietekst in de hero</label>
                  <Textarea
                    rows={3}
                    value={form.heroDescription || ""}
                    onChange={(e) => setForm({ ...form, heroDescription: e.target.value })}
                    placeholder={`Samen bouwen wij aan een sterke, betrokken en eerlijke gemeente ${form.municipalityName || "Hoogeveen"}.`}
                  />
                </div>
              </div>

              {/* Hero stats */}
              <div className="space-y-2.5">
                <label className="text-xs font-semibold text-foreground block">
                  Kerncijfers onder de hero-knoppen (4 tegels)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {(form.heroStats && form.heroStats.length > 0
                    ? form.heroStats
                    : [
                        { value: "1", label: "Fractie" },
                        { value: "100%", label: "Lokaal" },
                        { value: String(wijkenCount || 24), label: "Wijken & Dorpen" },
                        { value: "Direct", label: "Contact" },
                      ]
                  ).map((stat, idx) => (
                    <div key={idx} className="border border-border rounded-lg p-3 space-y-2 bg-muted/15">
                      <Input
                        value={stat.value}
                        onChange={(e) => {
                          const next = [...(form.heroStats || [])];
                          while (next.length <= idx) next.push({ value: "", label: "" });
                          next[idx] = { ...next[idx], value: e.target.value };
                          setForm({ ...form, heroStats: next });
                        }}
                        placeholder="Waarde (bijv. 2)"
                        className="h-8 text-xs font-semibold"
                      />
                      <Input
                        value={stat.label}
                        onChange={(e) => {
                          const next = [...(form.heroStats || [])];
                          while (next.length <= idx) next.push({ value: "", label: "" });
                          next[idx] = { ...next[idx], label: e.target.value };
                          setForm({ ...form, heroStats: next });
                        }}
                        placeholder="Label (bijv. Raadszetels)"
                        className="h-8 text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Hero background image upload */}
              <div className="border border-border rounded-lg p-4 bg-muted/15 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-28 h-16 rounded border border-dashed border-border bg-background/60 flex items-center justify-center overflow-hidden shrink-0">
                    {form.heroBackgroundUrl ? (
                      <img
                        src={form.heroBackgroundUrl}
                        alt="Hero achtergrond"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-5 h-5 text-muted-foreground" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground">Hero-achtergrondfoto (optioneel)</div>
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      Upload een eigen luchtfoto of sfeerbeeld van {form.municipalityName || "uw gemeente"} (PNG/JPG/WebP, max. 5 MB). Zonder eigen foto wordt een strakke achtergrond in uw primaire partijkleur getoond.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <label className="inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md border border-border bg-background hover:bg-muted text-xs font-medium cursor-pointer transition-colors">
                    {uploadingLogo === "hero" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>Upload foto</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={uploadingLogo !== null}
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        void handleLogoUpload("hero", f);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {form.heroBackgroundUrl && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 px-2 text-destructive hover:text-destructive"
                      onClick={() => void handleSaveBranding({ clearHeroBackground: true } as any)}
                      title="Hero-achtergrondfoto verwijderen"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <Button
                type="button"
                disabled={savingBranding}
                onClick={() => void handleSaveBranding()}
                className="gap-2"
              >
                {savingBranding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Huisstijl, hero & gegevens opslaan
              </Button>
            </div>

            {/* Clean starter reset for new partner party */}
            <div className="pt-6 border-t border-border">
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/5 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                    Schone start voor een nieuwe partij
                  </h3>
                  <p className="text-xs text-muted-foreground leading-relaxed max-w-2xl">
                    Richt u deze website in voor een andere partij dan Onafhankelijk Steenwijkerland? Met één klik verwijdert u alle voorbeeld-inhoud (nieuws, raadsleden, video&apos;s, agenda-items en foto&apos;s van Steenwijkerland) en start u schoon met 1 neutraal start-raadslid en 1 welkomstbericht. Uw beheerdersaccounts, partij-instellingen, SMTP/Stripe-kluis en huidige wijken blijven veilig bewaard.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0 border-amber-500/50 text-amber-700 dark:text-amber-300 hover:bg-amber-500/15 text-xs gap-2"
                  onClick={() =>
                    openStepUpConfirmation(
                      "Schone start uitvoeren",
                      { keepExistingWijken: true },
                      "reset-starter",
                      "Let op: alle bestaande demo-nieuwsberichten, raadsleden, agenda-evenementen, video's, podcasts en voorbeelddocumenten worden vervangen door 1 leeg start-raadslid en 1 welkomstbericht. Uw beheerdersaccounts, partij-instellingen, SMTP/Stripe-kluis en ingestelde wijken blijven behouden."
                    )
                  }
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Schone start uitvoeren
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ================= 2. CONTACT, IBAN & STRIPE ================= */}
        {activeSection === "finance" && (
          <div className="space-y-8">
            {/* Public contact info */}
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Contact, KvK-nummer & Social Media</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Zichtbaar in de voettekst (samen met het donatie-IBAN hieronder), op de contactpagina en in e-mails aan leden.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Contact e-mailadres</label>
                  <Input
                    type="email"
                    value={form.contactEmail}
                    onChange={(e) => setForm({ ...form, contactEmail: e.target.value })}
                    placeholder="info@echthoogeveen.nl"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Bezoek- of postadres (zichtbaar in footer)</label>
                  <Input
                    value={form.postalAddress}
                    onChange={(e) => setForm({ ...form, postalAddress: e.target.value })}
                    placeholder="Raadhuisplein 1, 7901 BP Hoogeveen"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">KvK-nummer (zichtbaar in footer)</label>
                  <Input
                    value={form.kvkNumber || ""}
                    onChange={(e) => setForm({ ...form, kvkNumber: e.target.value })}
                    placeholder="Bijv. 12345678"
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Facebook URL</label>
                  <Input
                    value={form.facebookUrl}
                    onChange={(e) => setForm({ ...form, facebookUrl: e.target.value })}
                    placeholder="https://www.facebook.com/..."
                  />
                </div>
                <div className="space-y-1.5 md:col-span-2">
                  <label className="text-xs font-semibold text-foreground">Instagram URL</label>
                  <Input
                    value={form.instagramUrl}
                    onChange={(e) => setForm({ ...form, instagramUrl: e.target.value })}
                    placeholder="https://www.instagram.com/..."
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingBranding}
                  onClick={() => void handleSaveBranding()}
                  className="gap-2"
                >
                  {savingBranding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Contactgegevens opslaan
                </Button>
              </div>
            </div>

            {/* Sensitive Financial & Stripe settings */}
            <div className="pt-6 border-t border-border space-y-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <Lock className="w-4 h-4 text-accent" />
                    Donatie-IBAN & Stripe-koppeling (versleutelde kluis)
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Het uitbetalingsrekeningnummer van Stripe stel je veilig in bij Stripe zelf. Vul hier de API-sleutels van het eigen Stripe-account van de partij in. Wijzigingen vereisen herbevestiging met wachtwoord (en 2FA).
                  </p>
                </div>
                {secrets && (
                  <div className="text-xs text-right shrink-0">
                    <span className={secrets.stripeConfigured ? "text-emerald-600 dark:text-emerald-400 font-semibold" : "text-muted-foreground"}>
                      {secrets.stripeConfigured ? `Stripe actief (${secrets.stripeSource})` : "Stripe niet gekoppeld"}
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Donatie-IBAN</label>
                  <Input
                    value={donationIban}
                    onChange={(e) => setDonationIban(e.target.value)}
                    placeholder="NL91 ABNA 0417 1643 00"
                    className="font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Ten name van</label>
                  <Input
                    value={donationAccountHolder}
                    onChange={(e) => setDonationAccountHolder(e.target.value)}
                    placeholder="Vereniging Echt Hoogeveen"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Omschrijving overboeking</label>
                  <Input
                    value={donationDescription}
                    onChange={(e) => setDonationDescription(e.target.value)}
                    placeholder="Vrijwillige donatie"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-foreground">Stripe Publishable Key</label>
                  <Input
                    value={stripePublishableKey}
                    onChange={(e) => setStripePublishableKey(e.target.value)}
                    placeholder="pk_live_..."
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-foreground">Stripe Secret Key</label>
                    {secrets?.hasStripeSecretKey && (
                      <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                        {secrets.stripeSecretKeyHint}
                      </span>
                    )}
                  </div>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={stripeSecretKey}
                    onChange={(e) => setStripeSecretKey(e.target.value)}
                    placeholder={
                      secrets?.hasStripeSecretKey
                        ? "Laat leeg om bestaande sleutel te behouden"
                        : "sk_live_... of rk_live_..."
                    }
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-foreground">Stripe Webhook Secret</label>
                    {secrets?.hasStripeWebhookSecret && (
                      <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                        {secrets.stripeWebhookSecretHint}
                      </span>
                    )}
                  </div>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={stripeWebhookSecret}
                    onChange={(e) => setStripeWebhookSecret(e.target.value)}
                    placeholder={
                      secrets?.hasStripeWebhookSecret
                        ? "Laat leeg om bestaand secret te behouden"
                        : "whsec_..."
                    }
                    className="font-mono text-xs"
                  />
                </div>
              </div>

              <div className="p-3.5 rounded-lg bg-muted/30 border border-border flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5">
                  <div className="font-semibold text-foreground">Stripe Webhook Endpoint voor deze website</div>
                  <div className="font-mono text-muted-foreground break-all">{webhookUrl}</div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs gap-1.5 shrink-0"
                  onClick={() => {
                    navigator.clipboard?.writeText(webhookUrl);
                    toast.success("Webhook URL gekopieerd.");
                  }}
                >
                  <Copy className="w-3.5 h-3.5" />
                  Kopieer URL
                </Button>
              </div>

              <div className="flex justify-end">
                <Button
                  type="button"
                  className="gap-2"
                  onClick={() =>
                    openStepUpConfirmation("IBAN & Stripe-instellingen opslaan", {
                      donationIban: donationIban.trim(),
                      donationAccountHolder: donationAccountHolder.trim(),
                      donationDescription: donationDescription.trim(),
                      stripePublishableKey: stripePublishableKey.trim(),
                      ...(stripeSecretKey.trim() ? { stripeSecretKey: stripeSecretKey.trim() } : {}),
                      ...(stripeWebhookSecret.trim() ? { stripeWebhookSecret: stripeWebhookSecret.trim() } : {}),
                    })
                  }
                >
                  <ShieldCheck className="w-4 h-4" />
                  Opslaan in versleutelde kluis
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ================= 3. E-MAIL & SMTP ================= */}
        {activeSection === "smtp" && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">SMTP Mailserver (nieuwsbrief & wachtwoordherstel)</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Wachtwoorden worden versleuteld opgeslagen in de kluis en nooit teruggezonden naar de browser.
                </p>
              </div>
              {secrets && (
                <div className="text-xs font-semibold">
                  {secrets.smtpConfigured ? (
                    <span className="text-emerald-600 dark:text-emerald-400">
                      SMTP actief ({secrets.smtpSource})
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400">SMTP nog niet geconfigureerd</span>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5 md:col-span-2">
                <label className="text-xs font-semibold text-foreground">SMTP Host</label>
                <Input
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="bijv. smtp.transip.email of mail.echthoogeveen.nl"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Poort</label>
                <Input
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  placeholder="587 of 465"
                  className="tabular-nums"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">SMTP Gebruikersnaam</label>
                <Input
                  value={smtpUser}
                  onChange={(e) => setSmtpUser(e.target.value)}
                  placeholder="info@echthoogeveen.nl"
                />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold text-foreground">SMTP Wachtwoord</label>
                  {secrets?.hasSmtpPass && (
                    <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400">
                      {secrets.smtpPassHint}
                    </span>
                  )}
                </div>
                <Input
                  type="password"
                  autoComplete="new-password"
                  value={smtpPass}
                  onChange={(e) => setSmtpPass(e.target.value)}
                  placeholder={
                    secrets?.hasSmtpPass ? "Laat leeg om huidig wachtwoord te behouden" : "SMTP wachtwoord"
                  }
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">Afzender (Van-naam & adres)</label>
                <Input
                  value={smtpFrom}
                  onChange={(e) => setSmtpFrom(e.target.value)}
                  placeholder={`"${form.partyName}" <${form.contactEmail}>`}
                />
              </div>
            </div>

            <div className="flex items-center justify-between flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={smtpSecure}
                  onChange={(e) => setSmtpSecure(e.target.checked)}
                  className="h-4 w-4 rounded border-border"
                />
                <span>Directe SSL/TLS gebruiken (meestal aan bij poort 465, uit bij STARTTLS op poort 587)</span>
              </label>

              <Button
                type="button"
                className="gap-2"
                onClick={() =>
                  openStepUpConfirmation("SMTP-instellingen opslaan", {
                    smtpHost: smtpHost.trim(),
                    smtpPort: smtpPort.trim() || "587",
                    smtpSecure,
                    smtpUser: smtpUser.trim(),
                    smtpFrom: smtpFrom.trim(),
                    ...(smtpPass.trim() ? { smtpPass: smtpPass.trim() } : {}),
                  })
                }
              >
                <ShieldCheck className="w-4 h-4" />
                SMTP opslaan in kluis
              </Button>
            </div>

            {/* Live test email box */}
            <div className="pt-6 border-t border-border space-y-3">
              <div className="text-xs font-semibold text-foreground">Verstuur een live testmail</div>
              <p className="text-xs text-muted-foreground">
                Sla eerst eventuele wijzigingen op en stuur daarna een testbericht om aflevering direct te controleren.
              </p>
              <div className="flex flex-col sm:flex-row gap-2 max-w-xl">
                <Input
                  type="email"
                  value={testEmailTarget}
                  onChange={(e) => setTestEmailTarget(e.target.value)}
                  placeholder="ontvanger@voorbeeld.nl"
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={sendingTestEmail}
                  onClick={() => void handleSendTestEmail()}
                  className="gap-2 shrink-0"
                >
                  {sendingTestEmail ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  Testmail verzenden
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ================= 4. BUURTKAART & WIJKEN ================= */}
        {activeSection === "map" && (
          <div className="space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Hero-buurtkaart & automatische wijkverdeling</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Kies de gemeentekaart en beheer de trefwoorden per wijk of dorp. Raadsstukken worden op basis van deze trefwoorden automatisch gekoppeld aan de juiste wijkpagina.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant={form.mapPreset === "hoogeveen" ? "default" : "outline"}
                  size="sm"
                  disabled={applyingPreset}
                  onClick={() => void handleApplyMapPreset("hoogeveen", "replace")}
                  className="text-xs gap-1.5"
                >
                  {applyingPreset ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <MapPin className="w-3.5 h-3.5" />}
                  Laad Hoogeveen (32 wijken & dorpen)
                </Button>
                <Button
                  type="button"
                  variant={form.mapPreset === "steenwijkerland" ? "default" : "outline"}
                  size="sm"
                  disabled={applyingPreset}
                  onClick={() => void handleApplyMapPreset("steenwijkerland", "replace")}
                  className="text-xs gap-1.5"
                >
                  Laad Steenwijkerland (43 kernen)
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={redistributing}
                  onClick={() => void handleRedistributeWijken()}
                  className="text-xs gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${redistributing ? "animate-spin" : ""}`} />
                  Herverdeel raadsstukken nu
                </Button>
              </div>
            </div>

            {/* Leaflet agenda map center */}
            <div className="p-4 rounded-lg border border-border bg-muted/15 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold text-foreground">
                    Middelpunt van de agendakaart (Leaflet)
                  </h4>
                  <p className="text-[11px] text-muted-foreground">
                    Bepaalt waarop de kaart op <code>/agenda</code> standaard inzoomt. Wordt automatisch bijgewerkt wanneer u hierboven een gemeentekaart-preset kiest.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={savingBranding}
                  onClick={() => void handleSaveBranding()}
                  className="text-xs gap-1.5 shrink-0"
                >
                  {savingBranding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  Kaartpositie opslaan
                </Button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Hoofdplaats op kaart</label>
                  <Input
                    value={form.mapCenterName || ""}
                    onChange={(e) => setForm({ ...form, mapCenterName: e.target.value })}
                    placeholder="Bijv. Hoogeveen"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Breedtegraad (Lat)</label>
                  <Input
                    type="number"
                    step="0.0001"
                    value={form.mapCenterLat ?? 52.7885}
                    onChange={(e) => setForm({ ...form, mapCenterLat: Number(e.target.value) })}
                    className="h-8 text-xs font-mono tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Lengtegraad (Lng)</label>
                  <Input
                    type="number"
                    step="0.0001"
                    value={form.mapCenterLng ?? 6.1172}
                    onChange={(e) => setForm({ ...form, mapCenterLng: Number(e.target.value) })}
                    className="h-8 text-xs font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Search bar */}
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="relative w-full sm:max-w-sm">
                <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={wijkFilter}
                  onChange={(e) => setWijkFilter(e.target.value)}
                  placeholder="Zoek wijk, dorp of trefwoord..."
                  className="pl-9 h-9 text-xs"
                />
              </div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {filteredWijken.length} van {wijkenList.length} wijken en kernen weergegeven
              </div>
            </div>

            {/* Clean dense table */}
            <div className="border border-border rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/30 border-b border-border text-muted-foreground uppercase tracking-wider text-[10px]">
                    <tr>
                      <th className="py-2.5 px-4 font-semibold">Wijk / Dorp</th>
                      <th className="py-2.5 px-4 font-semibold">Trefwoorden voor raadsstukken</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Gekoppelde stukken</th>
                      <th className="py-2.5 px-4 font-semibold text-right">Actie</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {filteredWijken.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-8 px-4 text-center text-muted-foreground">
                          Geen wijken gevonden. Klik hierboven op een gemeentekaart-preset om direct te starten.
                        </td>
                      </tr>
                    ) : (
                      filteredWijken.map((w) => {
                        const isEditing = editingWijkSlug === w.slug;
                        return (
                          <tr key={w.slug} className="hover:bg-muted/15 transition-colors">
                            <td className="py-2.5 px-4 align-top whitespace-nowrap">
                              <div className="font-semibold text-foreground">{w.naam}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {w.type || "Wijk/Kern"} · /{w.slug}
                              </div>
                            </td>
                            <td className="py-2.5 px-4 align-top">
                              {isEditing ? (
                                <div className="space-y-2">
                                  <Input
                                    value={editingKeywordsText}
                                    onChange={(e) => setEditingKeywordsText(e.target.value)}
                                    placeholder="Kommagescheiden trefwoorden, bijv. wolfsbos, valkenlaan, wijkcentrum"
                                    className="h-8 text-xs"
                                  />
                                  <div className="flex items-center gap-2">
                                    <Button
                                      type="button"
                                      size="sm"
                                      className="h-7 text-xs"
                                      disabled={savingWijkKeywords}
                                      onClick={() => void handleSaveWijkKeywords(w.slug)}
                                    >
                                      {savingWijkKeywords ? "Opslaan..." : "Opslaan & herverdelen"}
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-7 text-xs"
                                      onClick={() => setEditingWijkSlug(null)}
                                    >
                                      Annuleren
                                    </Button>
                                  </div>
                                </div>
                              ) : (
                                <div className="text-muted-foreground leading-relaxed">
                                  {Array.isArray(w.keywords) && w.keywords.length > 0
                                    ? w.keywords.join(", ")
                                    : w.naam.toLowerCase()}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 align-top text-right tabular-nums font-semibold text-foreground">
                              {w.councilTopicCount ?? 0}
                            </td>
                            <td className="py-2.5 px-4 align-top text-right whitespace-nowrap">
                              {!isEditing && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs text-accent hover:text-accent"
                                  onClick={() => {
                                    setEditingWijkSlug(w.slug);
                                    setEditingKeywordsText((w.keywords || [w.naam.toLowerCase()]).join(", "));
                                  }}
                                >
                                  Trefwoorden
                                </Button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ================= 5. RAADSINFORMATIESYSTEEM ================= */}
        {activeSection === "council" && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Koppeling Raadsinformatiesysteem</h3>
                <p className="text-xs text-muted-foreground mt-0.5 max-w-2xl">
                  Kies welk systeem <strong className="text-foreground">/raadspaneel?tab=agenda</strong> gebruikt om gemeenteraadsvergaderingen, parallelle raadsavonden en vergaderstukken op te halen. Alle agendapunten en bijlagen worden automatisch gekoppeld aan uw fractie en wijkkaart, zonder dat bestaande gegevens verloren gaan.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={savingBranding || testingNotubiz}
                onClick={() => void handleApplyHoogeveenNotubizPreset()}
                className="shrink-0 text-xs gap-1.5 border-accent/50 text-foreground hover:bg-accent/10"
              >
                <Sparkles className="w-3.5 h-3.5 text-accent" />
                Snelkoppeling: Hoogeveen (NotuBiz ID 572)
              </Button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {(
                [
                  {
                    id: "ibabs" as CouncilProviderId,
                    title: "iBabs",
                    subtitle: "steenwijkerland.bestuurlijkeinformatie.nl",
                    desc: "Gebruikt door o.a. Gemeente Steenwijkerland (Politieke Markt & Raadsvergadering).",
                  },
                  {
                    id: "notubiz" as CouncilProviderId,
                    title: "NotuBiz / Raadsinformatie",
                    subtitle: "hoogeveen.raadsinformatie.nl (API v1.17)",
                    desc: "Gebruikt door o.a. Gemeente Hoogeveen (inclusief parallelle Raadsavonden: Raadzaal & Commissiekamer).",
                  },
                ] as const
              ).map((opt) => {
                const selected = form.councilProvider === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setForm({
                        ...form,
                        councilProvider: opt.id,
                        ...(opt.id === "notubiz"
                          ? {
                              notubizMunicipalityName:
                                form.notubizMunicipalityName ||
                                (form.municipalityName.toLowerCase().includes("hoogeveen")
                                  ? "Gemeente Hoogeveen"
                                  : `Gemeente ${form.municipalityName || "Hoogeveen"}`),
                              notubizOrganisationId:
                                form.notubizOrganisationId ||
                                (form.municipalityName.toLowerCase().includes("hoogeveen") ? "572" : ""),
                              notubizPortalUrl:
                                !form.notubizPortalUrl || form.notubizPortalUrl.includes("hoogeveen.notubiz.nl")
                                  ? "https://hoogeveen.raadsinformatie.nl"
                                  : form.notubizPortalUrl,
                            }
                          : {}),
                      })
                    }
                    className={`text-left p-4 rounded-xl border transition-all ${
                      selected
                        ? "border-accent bg-accent/10 ring-1 ring-accent/40"
                        : "border-border hover:border-accent/50 bg-background"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-sm text-foreground">{opt.title}</span>
                        <div className="text-[11px] font-mono text-muted-foreground mt-0.5">{opt.subtitle}</div>
                      </div>
                      {selected ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-accent text-accent-foreground">
                          <CheckCircle2 className="w-3 h-3" />
                          Actief
                        </span>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">Selecteer</span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{opt.desc}</p>
                  </button>
                );
              })}
            </div>

            {form.councilProvider === "notubiz" && (
              <div className="pt-5 border-t border-border space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">Gemeentenaam in NotuBiz</label>
                    <Input
                      value={form.notubizMunicipalityName}
                      onChange={(e) => setForm({ ...form, notubizMunicipalityName: e.target.value })}
                      placeholder="Gemeente Hoogeveen"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">NotuBiz Organisatie-ID</label>
                    <div className="flex gap-2">
                      <Input
                        value={form.notubizOrganisationId}
                        onChange={(e) => setForm({ ...form, notubizOrganisationId: e.target.value })}
                        placeholder="Bijv. 572 (Hoogeveen)"
                        className="font-mono"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={testingNotubiz}
                        onClick={() => void handleLookupOrTestNotubiz(true)}
                        className="shrink-0 text-xs"
                      >
                        Zoek ID
                      </Button>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-foreground">NotuBiz Portaal-URL</label>
                    <Input
                      value={form.notubizPortalUrl}
                      onChange={(e) => setForm({ ...form, notubizPortalUrl: e.target.value })}
                      placeholder="https://hoogeveen.raadsinformatie.nl"
                    />
                  </div>
                </div>

                <div className="rounded-lg bg-muted/25 border border-border px-4 py-3 text-xs text-muted-foreground flex flex-wrap items-center justify-between gap-2">
                  <span>
                    De NotuBiz-scraper leest zowel reguliere vergaderingen als <strong className="text-foreground">parallelle bijeenkomsten</strong> (zoals <em>Raadsavond parallel</em> met Raadzaal en Commissiekamer) en koppelt alle PDF-bijlagen direct aan <strong className="text-foreground">/raadspaneel?tab=agenda</strong>.
                  </span>
                  {form.notubizPortalUrl && (
                    <a
                      href={form.notubizPortalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-accent hover:underline font-medium shrink-0"
                    >
                      <span>Open raadsportaal</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                {notubizTestResult && (
                  <div
                    className={`p-4 rounded-xl border text-xs space-y-2.5 ${
                      notubizTestResult.ok
                        ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100"
                        : "border-destructive/35 bg-destructive/10 text-destructive"
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      {notubizTestResult.ok ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      )}
                      <span className="font-medium">{notubizTestResult.message}</span>
                    </div>

                    {notubizTestResult.ok &&
                      Array.isArray(notubizTestResult.sampleMeetings) &&
                      notubizTestResult.sampleMeetings.length > 0 && (
                        <div className="pt-2 border-t border-emerald-500/20 space-y-1">
                          <div className="text-[11px] font-semibold uppercase tracking-wider opacity-80">
                            Gevonden vergaderingen & bijeenkomsten (voorbeeld):
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                            {notubizTestResult.sampleMeetings.map((m) => (
                              <div
                                key={m.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-background/70 border border-border/60 text-foreground"
                              >
                                <span className="truncate font-medium flex items-center gap-1.5">
                                  <Calendar className="w-3 h-3 text-accent shrink-0" />
                                  {m.title}
                                </span>
                                <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                                  {m.date}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>
                )}

                {notubizSyncSummary && (
                  <div className="p-4 rounded-xl border border-accent/35 bg-accent/10 text-xs space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-foreground flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-accent" />
                        Synchronisatie & wijkverdeling geslaagd voor {notubizSyncSummary.municipalityName}
                      </span>
                      <div className="flex items-center gap-3">
                        <a
                          href="/wijken-en-kernen"
                          className="inline-flex items-center gap-1 text-accent hover:underline font-semibold"
                        >
                          <span>Bekijk wijken</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <a
                          href="/raadspaneel?tab=agenda"
                          className="inline-flex items-center gap-1 text-accent hover:underline font-semibold"
                        >
                          <span>Bekijk in Raadspaneel</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
                      <div className="rounded-md bg-background/70 border border-border/60 px-3 py-2">
                        <div className="text-[10px] uppercase text-muted-foreground">Vergaderingen</div>
                        <div className="font-bold text-foreground tabular-nums">{notubizSyncSummary.subMeetingsScraped}</div>
                      </div>
                      <div className="rounded-md bg-background/70 border border-border/60 px-3 py-2">
                        <div className="text-[10px] uppercase text-muted-foreground">Nieuw / bijgewerkt</div>
                        <div className="font-bold text-foreground tabular-nums">
                          {notubizSyncSummary.topicsAdded} / {notubizSyncSummary.topicsUpdated}
                        </div>
                      </div>
                      <div className="rounded-md bg-background/70 border border-border/60 px-3 py-2">
                        <div className="text-[10px] uppercase text-muted-foreground">Raadsstukken</div>
                        <div className="font-bold text-foreground tabular-nums">{notubizSyncSummary.documentsFound}</div>
                      </div>
                      <div className="rounded-md bg-background/70 border border-border/60 px-3 py-2">
                        <div className="text-[10px] uppercase text-muted-foreground">Wijkkoppelingen</div>
                        <div className="font-bold text-foreground tabular-nums">
                          {notubizSyncSummary.wijkLinksCreated ?? notubizSyncSummary.wijkTopicsMatched}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-end gap-3 pt-1">
                  <div className="space-y-1">
                    <label htmlFor="notubiz-days-back" className="text-[11px] font-semibold text-muted-foreground block">
                      Periode ophalen (met terugwerkende kracht)
                    </label>
                    <select
                      id="notubiz-days-back"
                      value={notubizDaysBack}
                      onChange={(e) => setNotubizDaysBack(Number(e.target.value))}
                      disabled={syncingNotubiz}
                      className="h-9 rounded-md border border-border bg-background px-3 text-xs text-foreground font-medium focus:outline-none focus:ring-1 focus:ring-accent"
                    >
                      <option value={90}>Laatste 3 maanden (snel + PDF-cache)</option>
                      <option value={365}>1 jaar terug (terugwerkende kracht)</option>
                      <option value={730}>2 jaar terug (terugwerkende kracht)</option>
                      <option value={1460}>4 jaar terug (volledige raadsperiode)</option>
                    </select>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={testingNotubiz}
                    onClick={() => void handleLookupOrTestNotubiz(false)}
                    className="h-9 text-xs gap-2"
                  >
                    {testingNotubiz ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                    Test NotuBiz-verbinding
                  </Button>
                  <Button
                    type="button"
                    disabled={syncingNotubiz}
                    onClick={() => void handleSyncNotubizNow()}
                    className="h-9 text-xs gap-2"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingNotubiz ? "animate-spin" : ""}`} />
                    {syncingNotubiz ? "Ophalen & verdelen over wijken..." : "Nu raadsstukken ophalen & verdelen over wijken"}
                  </Button>
                </div>

                {/* NotuBiz Fraction Speakers & Automatic Video/CC Clipper */}
                <NotubizSpeakersConfigurator
                  token={token}
                  form={form}
                  setForm={setForm}
                  onSaveSettings={handleSaveBranding}
                  saving={savingBranding}
                />
              </div>
            )}

            {/* ================= PROVINCIALE STATEN & PROVINCIE-SCRAPER ================= */}
            <div className="pt-6 border-t border-border space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h4 className="font-display text-lg text-foreground flex items-center gap-2">
                    <Landmark className="w-4 h-4 text-accent" />
                    Provinciale Staten &amp; Provincie-scraper
                  </h4>
                  <p className="text-xs text-muted-foreground mt-0.5 max-w-2xl">
                    Koppel de provinciale Staten-stukken van uw provincie (zoals het{" "}
                    <strong className="text-foreground">Drents Parlement</strong> of{" "}
                    <strong className="text-foreground">Provincie Overijssel</strong>). Stukken over andere gemeenten
                    worden automatisch overgeslagen; relevante lokale en provinciebrede stukken worden verdeeld over uw
                    wijken- &amp; kernenpagina&apos;s en beschikbaar gemaakt voor steundossiers in het raadspaneel.
                  </p>
                </div>
                <a
                  href="/raadspaneel?tab=overijssel"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-accent hover:underline shrink-0"
                >
                  <span>Open Provincie-beheer in Raadspaneel</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(
                  [
                    {
                      id: "drenthe_go" as ProvinceProviderId,
                      title: "Provincie Drenthe (Drents Parlement)",
                      subtitle: "www.drentsparlement.nl · GO. vergaderen 9.0",
                      desc: "Haalt vergaderstukken van Provinciale Staten & Statencommissies op. Filtert automatisch alle 12 Drentse gemeenten op basis van uw eigen gemeente en wijken.",
                    },
                    {
                      id: "overijssel_notubiz" as ProvinceProviderId,
                      title: "Provincie Overijssel (NotuBiz / ORI)",
                      subtitle: "overijssel.notubiz.nl · OpenRaadsinformatie",
                      desc: "Synchroniseert Statenstukken uit Overijssel met automatische filtering op lokale kernen en provinciebreed beleid.",
                    },
                    {
                      id: "disabled" as ProvinceProviderId,
                      title: "Uitgeschakeld",
                      subtitle: "Alleen gemeentelijke raadsstukken",
                      desc: "Geen provinciale scraper actief; alleen de gemeenteraad wordt gesynchroniseerd.",
                    },
                  ] as const
                ).map((opt) => {
                  const selected = form.provinceProvider === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        if (opt.id === "drenthe_go") {
                          const defaultOrgans =
                            form.provinceOrgans && form.provinceOrgans.length > 0 && form.provinceProvider === "drenthe_go"
                              ? form.provinceOrgans
                              : ["Provinciale-Staten-PS", "Statencommissie"];
                          setProvinceOrgansText(defaultOrgans.join(", "));
                          setForm({
                            ...form,
                            provinceProvider: "drenthe_go",
                            provinceName: "Drenthe",
                            provincePortalUrl: "https://www.drentsparlement.nl",
                            provinceOrgans: defaultOrgans,
                          });
                        } else if (opt.id === "overijssel_notubiz") {
                          setProvinceOrgansText("");
                          setForm({
                            ...form,
                            provinceProvider: "overijssel_notubiz",
                            provinceName: "Overijssel",
                            provincePortalUrl: "https://overijssel.notubiz.nl",
                            provinceOrgans: [],
                          });
                        } else {
                          setForm({
                            ...form,
                            provinceProvider: "disabled",
                          });
                        }
                      }}
                      className={`text-left p-4 rounded-xl border transition-all ${
                        selected
                          ? "border-accent bg-accent/10 ring-1 ring-accent/40"
                          : "border-border hover:border-accent/50 bg-background"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-foreground">{opt.title}</span>
                        {selected && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-accent text-accent-foreground shrink-0">
                            <CheckCircle2 className="w-3 h-3" />
                            Actief
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-muted-foreground mt-0.5">{opt.subtitle}</div>
                      <p className="text-xs text-muted-foreground mt-2 leading-relaxed">{opt.desc}</p>
                    </button>
                  );
                })}
              </div>

              {form.provinceProvider !== "disabled" && (
                <div className="space-y-4 rounded-xl border border-border bg-muted/15 p-4">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-foreground">Provincienaam</label>
                      <Input
                        value={form.provinceName || ""}
                        onChange={(e) => setForm({ ...form, provinceName: e.target.value })}
                        placeholder="Drenthe of Overijssel"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-foreground">Provinciaal Portaal-URL</label>
                      <Input
                        value={form.provincePortalUrl || ""}
                        onChange={(e) => setForm({ ...form, provincePortalUrl: e.target.value })}
                        placeholder="https://www.drentsparlement.nl"
                      />
                    </div>
                    {form.provinceProvider === "drenthe_go" && (
                      <div className="space-y-1.5">
                        <label className="text-xs font-semibold text-foreground">
                          Vergaderorganen (GO. vergaderen paden)
                        </label>
                        <Input
                          value={provinceOrgansText}
                          onChange={(e) => setProvinceOrgansText(e.target.value)}
                          placeholder="Provinciale-Staten-PS, Statencommissie"
                          className="font-mono text-xs"
                        />
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-foreground">
                        Extra lokale trefwoorden (optioneel, komma-gescheiden)
                      </label>
                      <Input
                        value={provinceIncludeText}
                        onChange={(e) => setProvinceIncludeText(e.target.value)}
                        placeholder={`Wordt automatisch aangevuld met ${form.municipalityName} + alle wijken/kernen`}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Alle ingestelde wijken &amp; dorpen van <strong>{form.municipalityName}</strong> worden al
                        automatisch meegenomen. Voeg hier eventueel regionale wegen of projectnamen toe (bijv. A37,
                        Hoogeveense Vaart).
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-xs font-semibold text-foreground">
                        Extra uitsluitingen (optioneel, komma-gescheiden)
                      </label>
                      <Input
                        value={provinceExcludeText}
                        onChange={(e) => setProvinceExcludeText(e.target.value)}
                        placeholder="Andere gemeenten worden al automatisch uitgesloten"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Alle overige gemeenten en dorpen in {form.provinceName} worden automatisch genegeerd vóór
                        download. Voeg hier extra lokale uitzonderingen toe.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-center gap-4 pt-1">
                    <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={form.provinceIncludeGeneric !== false}
                        onChange={(e) => setForm({ ...form, provinceIncludeGeneric: e.target.checked })}
                        className="h-4 w-4 rounded border-border"
                      />
                      <span>Provinciebrede / generieke stukken ook meenemen (aanbevolen voor steundossiers)</span>
                    </label>
                    <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={form.provinceAutoDistributeWijken !== false}
                        onChange={(e) => setForm({ ...form, provinceAutoDistributeWijken: e.target.checked })}
                        className="h-4 w-4 rounded border-border"
                      />
                      <span>Automatisch verdelen over wijken- &amp; kernenpagina&apos;s</span>
                    </label>
                  </div>

                  {provinceTestResult && (
                    <div
                      className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                        provinceTestResult.ok
                          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-950 dark:text-emerald-100"
                          : "border-destructive/35 bg-destructive/10 text-destructive"
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        {provinceTestResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span className="font-medium">{provinceTestResult.message}</span>
                      </div>
                      {provinceTestResult.ok &&
                        Array.isArray(provinceTestResult.sampleMeetings) &&
                        provinceTestResult.sampleMeetings.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                            {provinceTestResult.sampleMeetings.map((m, idx) => (
                              <div
                                key={`${m.url}-${idx}`}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md bg-background/70 border border-border/60 text-foreground"
                              >
                                <span className="truncate font-medium flex items-center gap-1.5">
                                  <Calendar className="w-3 h-3 text-accent shrink-0" />
                                  {m.title}
                                </span>
                                <span className="text-[11px] font-mono text-muted-foreground shrink-0">{m.date}</span>
                              </div>
                            ))}
                          </div>
                        )}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={testingProvince}
                      onClick={() => void handleTestProvince()}
                      className="h-9 text-xs gap-2"
                    >
                      {testingProvince ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <FileText className="w-3.5 h-3.5" />
                      )}
                      Test Provincie-verbinding
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={startingProvinceSync || Boolean(provinceSyncStatus?.isRunning)}
                      onClick={() => void handleStartProvinceSync()}
                      className="h-9 text-xs gap-2"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${
                          startingProvinceSync || provinceSyncStatus?.isRunning ? "animate-spin" : ""
                        }`}
                      />
                      {provinceSyncStatus?.isRunning
                        ? `Sync Provincie ${form.provinceName} bezig...`
                        : startingProvinceSync
                        ? "Provinciale sync starten..."
                        : `Haal Provincie ${form.provinceName} stukken op & verdeel`}
                    </Button>
                    {provinceSyncStatus?.isRunning && (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={cancellingProvinceSync}
                        onClick={() => void handleCancelProvinceSync()}
                        className="h-9 text-xs gap-1.5"
                      >
                        <Square className="w-3 h-3" />
                        Stop sync
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={redistributingProvince}
                      onClick={() => void handleRedistributeProvinceWijken()}
                      className="h-9 text-xs gap-2"
                    >
                      <MapPin className={`w-3.5 h-3.5 ${redistributingProvince ? "animate-spin" : ""}`} />
                      Herverdeel over wijken
                    </Button>
                  </div>

                  {/* Live voortgangs- en statuspaneel Provincie-sync */}
                  <div className="rounded-xl border border-border bg-background/80 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-foreground">
                          Live status Provincie {form.provinceName} synchronisatie
                        </span>
                        {provinceSyncStatus?.isRunning ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Actief bezig
                          </span>
                        ) : provinceSyncStatus?.error ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-destructive/15 text-destructive border border-destructive/30">
                            <AlertCircle className="w-3 h-3" />
                            Fout
                          </span>
                        ) : provinceSyncStatus?.completedAt ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                            <CheckCircle2 className="w-3 h-3" />
                            Voltooid
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-muted text-muted-foreground">
                            Gereed
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={refreshingProvinceStatus}
                          onClick={async () => {
                            setRefreshingProvinceStatus(true);
                            await fetchProvinceSyncStatus(true);
                            setRefreshingProvinceStatus(false);
                          }}
                          className="h-7 px-2 text-[11px] gap-1"
                        >
                          <RefreshCw className={`w-3 h-3 ${refreshingProvinceStatus ? "animate-spin" : ""}`} />
                          Vernieuw
                        </Button>
                        <a
                          href="/raadspaneel"
                          className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-border text-[11px] font-medium text-foreground hover:bg-muted transition-colors"
                        >
                          Open archief in Raadspaneel
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>

                    {provinceSyncStatus?.currentAction && (
                      <div className="text-xs text-muted-foreground flex items-center gap-2">
                        {provinceSyncStatus.isRunning && <Loader2 className="w-3.5 h-3.5 animate-spin text-accent shrink-0" />}
                        <span className="truncate">{provinceSyncStatus.currentAction}</span>
                        {provinceSyncStatus.currentYear && (
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-muted text-foreground shrink-0">
                            Jaar {provinceSyncStatus.currentYear}
                          </span>
                        )}
                      </div>
                    )}

                    {provinceSyncStatus && provinceSyncStatus.totalMeetingsFound > 0 && (
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-muted-foreground font-mono">
                          <span>
                            Vergaderingen verwerkt: {provinceSyncStatus.processedMeetings} /{" "}
                            {provinceSyncStatus.totalMeetingsFound}
                          </span>
                          <span>
                            {Math.min(
                              100,
                              Math.round(
                                (provinceSyncStatus.processedMeetings /
                                  Math.max(1, provinceSyncStatus.totalMeetingsFound)) *
                                  100
                              )
                            )}
                            %
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                          <div
                            className="h-full bg-accent transition-all duration-300"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (provinceSyncStatus.processedMeetings /
                                    Math.max(1, provinceSyncStatus.totalMeetingsFound)) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">In archief</div>
                        <div className="text-sm font-bold text-foreground font-mono">
                          {provinceArchiveTotal !== null
                            ? provinceArchiveTotal
                            : provinceSyncStatus?.savedDocuments ?? 0}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Opgeslagen (run)
                        </div>
                        <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                          {provinceSyncStatus?.savedDocuments ?? 0}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Lokaal / Generiek
                        </div>
                        <div className="text-sm font-bold text-foreground font-mono">
                          {provinceSyncStatus?.localCount ?? provinceSyncStatus?.steenwijkerlandCount ?? 0}
                          <span className="text-muted-foreground font-normal"> / </span>
                          {provinceSyncStatus?.provinciebreedCount ?? 0}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Uitgesloten
                        </div>
                        <div className="text-sm font-bold text-muted-foreground font-mono">
                          {provinceSyncStatus?.excludedDocuments ?? 0}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2">
                        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                          Wijkkoppelingen
                        </div>
                        <div className="text-sm font-bold text-accent font-mono">
                          {provinceSyncStatus?.wijkLinksCreated ?? 0}
                        </div>
                      </div>
                    </div>

                    {provinceSyncStatus?.error && (
                      <div className="p-2.5 rounded-lg border border-destructive/35 bg-destructive/10 text-destructive text-xs flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{provinceSyncStatus.error}</span>
                      </div>
                    )}

                    {(provinceSyncStatus?.startedAt || provinceSyncStatus?.completedAt) && (
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                        {provinceSyncStatus.startedAt && (
                          <span>
                            Gestart:{" "}
                            {new Date(provinceSyncStatus.startedAt).toLocaleString("nl-NL", {
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                            })}
                          </span>
                        )}
                        {provinceSyncStatus.completedAt && (
                          <span>
                            Afgerond:{" "}
                            {new Date(provinceSyncStatus.completedAt).toLocaleString("nl-NL", {
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                              second: "2-digit",
                            })}
                          </span>
                        )}
                      </div>
                    )}

                    {Array.isArray(provinceSyncStatus?.logs) && provinceSyncStatus.logs.length > 0 && (
                      <div className="rounded-lg border border-border/80 bg-zinc-950/90 text-zinc-100 p-2.5 space-y-1 max-h-40 overflow-y-auto font-mono text-[11px]">
                        <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-zinc-400 pb-1 border-b border-zinc-800">
                          <Terminal className="w-3 h-3" />
                          Laatste sync-meldingen
                        </div>
                        {provinceSyncStatus.logs.slice(-10).map((entry, idx) => (
                          <div
                            key={`${entry.timestamp}-${idx}`}
                            className={
                              entry.level === "error"
                                ? "text-red-400"
                                : entry.level === "warn"
                                ? "text-amber-300"
                                : entry.level === "success"
                                ? "text-emerald-400"
                                : "text-zinc-300"
                            }
                          >
                            <span className="text-zinc-500 mr-1.5">
                              {new Date(entry.timestamp).toLocaleTimeString("nl-NL", {
                                hour: "2-digit",
                                minute: "2-digit",
                                second: "2-digit",
                              })}
                            </span>
                            {entry.message}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-4 border-t border-border flex-wrap gap-3">
              <label className="inline-flex items-center gap-2 text-xs text-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={form.autoSyncEnabled !== false}
                  onChange={(e) => setForm({ ...form, autoSyncEnabled: e.target.checked })}
                  className="h-4 w-4 rounded border-border"
                />
                <span>Automatische synchronisatie van nieuwe raadsstukken actief</span>
              </label>

              <Button
                type="button"
                disabled={savingBranding}
                onClick={() => void handleSaveBranding()}
                className="gap-2"
              >
                {savingBranding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Raads- &amp; Provincie-instellingen opslaan
              </Button>
            </div>
          </div>
        )}

        {/* ================= 6. RAADSFRACTIES & PROGRAMMA'S ================= */}
        {activeSection === "otherParties" && (
          <OtherPartiesProgramsManager
            token={token}
            municipalityName={form.municipalityName}
            onUpdated={() => {
              void loadSettings();
            }}
          />
        )}

        {/* Recent audit trail */}
        {recentAudit.length > 0 && (
          <div className="pt-6 border-t border-border space-y-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Recente wijzigingen in partij-instellingen
            </h4>
            <div className="border border-border rounded-lg overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/25 border-b border-border text-[10px] uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="py-2 px-3 font-semibold">Tijdstip</th>
                    <th className="py-2 px-3 font-semibold">Beheerder</th>
                    <th className="py-2 px-3 font-semibold">Actie</th>
                    <th className="py-2 px-3 font-semibold">Velden</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {recentAudit.slice(0, 6).map((log) => (
                    <tr key={log.id}>
                      <td className="py-2 px-3 text-muted-foreground tabular-nums whitespace-nowrap">
                        {log.timestamp ? new Date(log.timestamp).toLocaleString("nl-NL") : "-"}
                      </td>
                      <td className="py-2 px-3 font-medium text-foreground">{log.actorUsername}</td>
                      <td className="py-2 px-3 text-muted-foreground">{log.action}</td>
                      <td className="py-2 px-3 text-muted-foreground">
                        {(log.changedFields || []).join(", ") || "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Step-up authentication dialog */}
      <Dialog open={stepUpOpen} onOpenChange={(open) => !savingSensitive && setStepUpOpen(open)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-accent" />
              <span>{stepUpTitle}</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              {stepUpDescription}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleConfirmStepUp} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Huidig beheerderswachtwoord</label>
              <Input
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Voer uw wachtwoord in"
              />
            </div>

            {stepUpNeedsTotp && (
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-foreground">6-cijferige 2FA-code (Google Authenticator)</label>
                <Input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/[^0-9]/g, ""))}
                  placeholder="123456"
                  className="font-mono tracking-widest text-center text-base"
                />
              </div>
            )}

            <DialogFooter className="gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={savingSensitive}
                onClick={() => setStepUpOpen(false)}
              >
                Annuleren
              </Button>
              <Button
                type="submit"
                disabled={savingSensitive}
                variant={stepUpMode === "reset-starter" ? "destructive" : "default"}
                className="gap-2"
              >
                {savingSensitive ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                {stepUpMode === "reset-starter"
                  ? "Bevestigen & schone start uitvoeren"
                  : "Bevestigen & versleuteld opslaan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default PartySettingsManager;
