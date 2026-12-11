import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type MapPresetId = "steenwijkerland" | "hoogeveen" | "custom";
export type CouncilProviderId = "ibabs" | "notubiz";

export interface PublicPartySettings {
  partyName: string;
  partyShortName: string;
  slogan: string;
  portalSubtitle: string;
  twoFactorIssuer: string;
  municipalityName: string;
  logoUrl: string;
  logoDarkUrl: string;
  faviconUrl: string;
  contactEmail: string;
  postalAddress: string;
  facebookUrl: string;
  instagramUrl: string;
  primaryColor: string;
  accentColor: string;
  surfaceTone: "dark" | "light";
  donationIban: string;
  donationAccountHolder: string;
  donationDescription: string;
  stripePublishableKey: string;
  mapPreset: MapPresetId;
  councilProvider: CouncilProviderId;
  notubizMunicipalityName: string;
  notubizOrganisationId: string;
  notubizPortalUrl: string;
  autoSyncEnabled: boolean;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_HEX_PRIMARY = "#143627";
export const DEFAULT_HEX_ACCENT = "#EAB308";

export const DEFAULT_PARTY_SETTINGS: PublicPartySettings = {
  partyName: "Onafhankelijk Steenwijkerland",
  partyShortName: "OSL",
  slogan: "Dichtbij de inwoner van Steenwijkerland",
  portalSubtitle: "Ledenportaal Steenwijkerland",
  twoFactorIssuer: "Onafhankelijk Steenwijkerland",
  municipalityName: "Steenwijkerland",
  logoUrl: "",
  logoDarkUrl: "",
  faviconUrl: "",
  contactEmail: "info@onafhankelijksteenwijkerland.nl",
  postalAddress: "Vendelweg 1, 8331 XE Steenwijk",
  facebookUrl: "https://www.facebook.com/onafhankelijksteenwijkerland",
  instagramUrl: "https://www.instagram.com/onafhankelijksteenwijkerland",
  primaryColor: DEFAULT_HEX_PRIMARY,
  accentColor: DEFAULT_HEX_ACCENT,
  surfaceTone: "dark",
  donationIban: "NL91 RBRB 0823 4192 11",
  donationAccountHolder: "Onafhankelijk Steenwijkerland",
  donationDescription: "Vrijwillige donatie Onafhankelijk Steenwijkerland",
  stripePublishableKey: "",
  mapPreset: "steenwijkerland",
  councilProvider: "ibabs",
  notubizMunicipalityName: "",
  notubizOrganisationId: "",
  notubizPortalUrl: "",
  autoSyncEnabled: true,
};

const CACHE_KEY = "party_settings_public_cache_v1";

export function parseHexRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function hexToHslComponents(hex: string): { h: number; s: number; l: number } | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      default:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function hexToHslTriplet(hex: string): string | null {
  const hsl = hexToHslComponents(hex);
  if (!hsl) return null;
  return `${hsl.h} ${hsl.s}% ${hsl.l}%`;
}

export function getRelativeLuminance(hex: string): number {
  const rgb = parseHexRgb(hex);
  if (!rgb) return 0;
  const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

export function getContrastRatio(hexA: string, hexB: string): number {
  const lumA = getRelativeLuminance(hexA);
  const lumB = getRelativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function applyPartyThemeTokens(settings: PublicPartySettings): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const primaryHex = (settings.primaryColor || DEFAULT_HEX_PRIMARY).toUpperCase();
  const accentHex = (settings.accentColor || DEFAULT_HEX_ACCENT).toUpperCase();

  const isDefaultPrimary = primaryHex === DEFAULT_HEX_PRIMARY;
  const isDefaultAccent = accentHex === DEFAULT_HEX_ACCENT;

  if (isDefaultPrimary) {
    root.style.removeProperty("--primary");
    root.style.removeProperty("--primary-foreground");
    root.style.removeProperty("--twente-red");
    root.style.removeProperty("--party-primary-hex");
  } else {
    const primaryTriplet = hexToHslTriplet(primaryHex);
    if (primaryTriplet) {
      const whiteContrast = getContrastRatio(primaryHex, "#FFFFFF");
      const darkContrast = getContrastRatio(primaryHex, "#0F172A");
      root.style.setProperty("--primary", primaryTriplet);
      root.style.setProperty("--primary-foreground", whiteContrast >= darkContrast ? "48 40% 98%" : "222 47% 11%");
      root.style.setProperty("--twente-red", primaryTriplet);
      root.style.setProperty("--party-primary-hex", primaryHex);
    }
  }

  if (isDefaultAccent) {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-foreground");
    root.style.removeProperty("--ring");
    root.style.removeProperty("--twente-gold");
    root.style.removeProperty("--twente-gold-bright");
    root.style.removeProperty("--party-accent-hex");
  } else {
    const accentHsl = hexToHslComponents(accentHex);
    if (accentHsl) {
      const accentTriplet = `${accentHsl.h} ${accentHsl.s}% ${accentHsl.l}%`;
      const brightTriplet = `${accentHsl.h} ${accentHsl.s}% ${Math.min(82, accentHsl.l + 10)}%`;
      const whiteContrast = getContrastRatio(accentHex, "#FFFFFF");
      const darkContrast = getContrastRatio(accentHex, "#0F172A");
      root.style.setProperty("--accent", accentTriplet);
      root.style.setProperty("--accent-foreground", darkContrast >= whiteContrast ? "222 47% 11%" : "48 40% 98%");
      root.style.setProperty("--ring", accentTriplet);
      root.style.setProperty("--twente-gold", accentTriplet);
      root.style.setProperty("--twente-gold-bright", brightTriplet);
      root.style.setProperty("--party-accent-hex", accentHex);
    }
  }

  // Update favicon dynamically when custom favicon is uploaded
  if (settings.faviconUrl && settings.faviconUrl.trim()) {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    if (link.href !== settings.faviconUrl) {
      link.href = settings.faviconUrl;
    }
  }
}

function readCachedSettings(): PublicPartySettings {
  if (typeof window === "undefined") return DEFAULT_PARTY_SETTINGS;
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return DEFAULT_PARTY_SETTINGS;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && typeof parsed.partyName === "string") {
      return { ...DEFAULT_PARTY_SETTINGS, ...parsed };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_PARTY_SETTINGS;
}

interface PartySettingsContextValue {
  settings: PublicPartySettings;
  loading: boolean;
  refreshPartySettings: () => Promise<PublicPartySettings>;
  isCustomBranding: boolean;
}

const PartySettingsContext = createContext<PartySettingsContextValue>({
  settings: DEFAULT_PARTY_SETTINGS,
  loading: false,
  refreshPartySettings: async () => DEFAULT_PARTY_SETTINGS,
  isCustomBranding: false,
});

export const PartySettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [settings, setSettings] = useState<PublicPartySettings>(() => readCachedSettings());
  const [loading, setLoading] = useState(true);

  const refreshPartySettings = useCallback(async (): Promise<PublicPartySettings> => {
    try {
      const res = await fetch("/api/party-settings/public", { cache: "no-store" });
      if (!res.ok) {
        return settings;
      }
      const data = await res.json();
      if (data && typeof data === "object" && typeof data.partyName === "string") {
        const merged: PublicPartySettings = { ...DEFAULT_PARTY_SETTINGS, ...data };
        setSettings(merged);
        applyPartyThemeTokens(merged);
        try {
          window.localStorage.setItem(CACHE_KEY, JSON.stringify(merged));
        } catch {
          // ignore quota error
        }
        return merged;
      }
    } catch {
      // keep current/cached defaults silently
    } finally {
      setLoading(false);
    }
    return settings;
  }, []);

  useEffect(() => {
    applyPartyThemeTokens(settings);
    void refreshPartySettings();
  }, [refreshPartySettings]);

  const isCustomBranding = useMemo(() => {
    return (
      settings.partyName !== DEFAULT_PARTY_SETTINGS.partyName ||
      Boolean(settings.logoUrl) ||
      Boolean(settings.logoDarkUrl) ||
      settings.primaryColor.toUpperCase() !== DEFAULT_HEX_PRIMARY ||
      settings.accentColor.toUpperCase() !== DEFAULT_HEX_ACCENT
    );
  }, [settings]);

  const value = useMemo(
    () => ({
      settings,
      loading,
      refreshPartySettings,
      isCustomBranding,
    }),
    [settings, loading, refreshPartySettings, isCustomBranding]
  );

  return <PartySettingsContext.Provider value={value}>{children}</PartySettingsContext.Provider>;
};

export function usePartySettings(): PartySettingsContextValue {
  return useContext(PartySettingsContext);
}
