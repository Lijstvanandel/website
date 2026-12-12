import fs from "fs";
import path from "path";
import crypto from "crypto";
import {
  getEffectivePartySettings,
  isDefaultOslParty,
  type PublicPartySettings,
} from "./partySettingsService";

export type PwaIconVariant = "192" | "512" | "maskable-512" | "apple-180" | "favicon-32";

interface PwaIconCacheEntry {
  buffer: Buffer;
  contentType: string;
}

const iconCache = new Map<string, PwaIconCacheEntry>();
const MAX_ICON_CACHE_ENTRIES = 40;

function setIconCache(key: string, entry: PwaIconCacheEntry): void {
  if (iconCache.size >= MAX_ICON_CACHE_ENTRIES) {
    const firstKey = iconCache.keys().next().value;
    if (firstKey) iconCache.delete(firstKey);
  }
  iconCache.set(key, entry);
}

export function clearPwaIconCache(): void {
  iconCache.clear();
}

function escapeXml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function getRelativeLuminance(hex: string): number {
  const clean = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 0;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

/**
 * Deterministic short cache-busting signature derived from the active party's PWA branding.
 * Changes immediately whenever party name, colors, or logo/favicon are updated in Partij-instellingen.
 */
export function getPwaBrandSignature(settingsInput?: PublicPartySettings): string {
  const s = settingsInput || getEffectivePartySettings();
  const seed = [
    s.partyName || "",
    s.partyShortName || "",
    s.municipalityName || "",
    s.primaryColor || "",
    s.accentColor || "",
    s.surfaceTone || "",
    s.logoUrl || "",
    s.logoDarkUrl || "",
    s.faviconUrl || "",
    s.updatedAt || "",
  ].join("|");
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 10);
}

/**
 * Computes a home-screen compliant short_name (<= 12 characters).
 */
export function getPwaShortName(settingsInput?: PublicPartySettings): string {
  const s = settingsInput || getEffectivePartySettings();
  const shortCandidate = String(s.partyShortName || "").trim();
  if (shortCandidate && shortCandidate.length <= 12) {
    return shortCandidate;
  }
  const fullName = String(s.partyName || "").trim();
  if (fullName && fullName.length <= 12) {
    return fullName;
  }
  if (fullName) {
    const initials = fullName
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => w[0]?.toUpperCase() || "")
      .join("")
      .slice(0, 6);
    if (initials.length >= 2) return initials;
    return fullName.slice(0, 12).trim();
  }
  return "Portaal";
}

/**
 * Builds the dynamic Web App Manifest JSON for the active party.
 */
export function buildDynamicPwaManifest(settingsInput?: PublicPartySettings) {
  const s = settingsInput || getEffectivePartySettings();
  const isOsl = isDefaultOslParty(s);
  const sig = getPwaBrandSignature(s);
  const partyName = (s.partyName || "Onafhankelijk Steenwijkerland").trim();
  const shortName = getPwaShortName(s);
  const municipality = (s.municipalityName || "Steenwijkerland").trim();
  const themeColor = /^#[0-9a-fA-F]{6}$/.test(String(s.primaryColor || ""))
    ? s.primaryColor.trim()
    : "#143627";
  const backgroundColor = s.surfaceTone === "light" ? "#ffffff" : themeColor;

  const description = isOsl
    ? "Officiële website en ledenportaal van Onafhankelijk Steenwijkerland (OSL) met nieuws, fractieleden, standpunten, agenda en wijkpagina's."
    : `Officiële website en ledenportaal van ${partyName}${shortName && shortName !== partyName ? ` (${shortName})` : ""} in ${municipality} met nieuws, fractieleden, standpunten, agenda en wijkpagina's.`;

  return {
    id: "/",
    name: partyName,
    short_name: shortName,
    description,
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: themeColor,
    background_color: backgroundColor,
    lang: "nl-NL",
    icons: [
      {
        src: `/pwa-192x192.png?v=${sig}`,
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `/pwa-512x512.png?v=${sig}`,
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `/pwa-maskable-512x512.png?v=${sig}`,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

/**
 * Safely resolves a local site image URL (e.g. /uploads/..., /assets/...) to an on-disk path.
 * Strictly path-confined to workspace public/ and dist/ directories; rejects external URLs and path traversal.
 */
function resolveSafeLocalImagePath(rawUrl?: string | null): string | null {
  const cleaned = String(rawUrl || "").trim().split("?")[0].split("#")[0];
  if (!cleaned || !cleaned.startsWith("/") || cleaned.startsWith("//") || cleaned.includes("..")) {
    return null;
  }
  const rel = cleaned.replace(/^\/+/, "");
  const candidateRoots = [
    path.resolve(process.cwd(), "public"),
    path.resolve(process.cwd(), "dist"),
  ];

  for (const root of candidateRoots) {
    const resolved = path.resolve(root, rel);
    if (!resolved.startsWith(root + path.sep)) continue;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        return resolved;
      }
    } catch {
      // ignore fs race
    }
  }
  return null;
}

/**
 * Generates a high-contrast geometric monogram SVG badge for parties that haven't uploaded a logo yet.
 * Respects Android's 80% safe zone when maskable=true.
 */
export function buildPartyMonogramSvg(
  settingsInput: PublicPartySettings,
  size: number,
  maskable: boolean
): string {
  const bg = /^#[0-9a-fA-F]{6}$/.test(String(settingsInput.primaryColor || ""))
    ? settingsInput.primaryColor.trim()
    : "#143627";
  const accent = /^#[0-9a-fA-F]{6}$/.test(String(settingsInput.accentColor || ""))
    ? settingsInput.accentColor.trim()
    : "#EAB308";
  const isLightBg = getRelativeLuminance(bg) > 0.45;
  const textColor = isLightBg ? "#0F172A" : "#FFFFFF";

  const shortLabel = getPwaShortName(settingsInput).toUpperCase().slice(0, 4);
  const safeFactor = maskable ? 0.68 : 0.84;
  const ringRadius = Math.round((size * safeFactor) / 2);
  const center = size / 2;
  const strokeWidth = Math.max(2, Math.round(size * 0.032));
  const fontSize =
    shortLabel.length <= 2
      ? Math.round(size * (maskable ? 0.30 : 0.38))
      : shortLabel.length === 3
        ? Math.round(size * (maskable ? 0.24 : 0.30))
        : Math.round(size * (maskable ? 0.19 : 0.24));
  const rx = maskable ? 0 : Math.round(size * 0.18);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <rect x="0" y="0" width="${size}" height="${size}" rx="${rx}" ry="${rx}" fill="${escapeXml(bg)}" />
  <circle cx="${center}" cy="${center}" r="${ringRadius}" fill="none" stroke="${escapeXml(accent)}" stroke-width="${strokeWidth}" stroke-opacity="0.92" />
  <text x="${center}" y="${center}" fill="${escapeXml(textColor)}" font-family="Inter, Arial, Helvetica, sans-serif" font-weight="800" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central" letter-spacing="${Math.round(size * 0.01)}">${escapeXml(shortLabel)}</text>
</svg>`;
}

const STATIC_OSL_ICON_FILES: Record<PwaIconVariant, string> = {
  "192": "pwa-192x192.png",
  "512": "pwa-512x512.png",
  "maskable-512": "pwa-maskable-512x512.png",
  "apple-180": "apple-touch-icon.png",
  "favicon-32": "favicon-32x32.png",
};

const ICON_VARIANT_DIMENSIONS: Record<PwaIconVariant, { size: number; maskable: boolean }> = {
  "192": { size: 192, maskable: false },
  "512": { size: 512, maskable: false },
  "maskable-512": { size: 512, maskable: true },
  "apple-180": { size: 180, maskable: false },
  "favicon-32": { size: 32, maskable: false },
};

async function loadSharpModule(): Promise<any | null> {
  try {
    const mod = await import("sharp");
    return mod.default || mod;
  } catch {
    return null;
  }
}

/**
 * Dynamically renders a compliant PNG icon for the active party.
 * - Preserves existing static OSL icons verbatim when running default OSL without custom logos.
 * - Uses uploaded party logo (with 15%+ safe-zone padding for maskable icons) when available.
 * - Falls back to a high-contrast party monogram PNG (never OSL's logo) when custom party has no logo yet.
 */
export async function renderDynamicPwaIconPng(
  variant: PwaIconVariant,
  settingsInput?: PublicPartySettings
): Promise<PwaIconCacheEntry | null> {
  const s = settingsInput || getEffectivePartySettings();
  const isOsl = isDefaultOslParty(s);
  const hasCustomLogo = Boolean(
    String(s.logoUrl || "").trim() ||
      String(s.logoDarkUrl || "").trim() ||
      String(s.faviconUrl || "").trim()
  );

  // Fast path: default OSL with no custom uploaded logo -> serve existing static OSL PNGs verbatim
  if (isOsl && !hasCustomLogo) {
    const filename = STATIC_OSL_ICON_FILES[variant];
    const staticPath = resolveSafeLocalImagePath(`/${filename}`);
    if (staticPath) {
      return {
        buffer: fs.readFileSync(staticPath),
        contentType: "image/png",
      };
    }
  }

  const sig = getPwaBrandSignature(s);
  const cacheKey = `${variant}:${sig}`;
  const cached = iconCache.get(cacheKey);
  if (cached) return cached;

  const { size, maskable } = ICON_VARIANT_DIMENSIONS[variant];
  const sharp = await loadSharpModule();

  // Select best uploaded image for the requested variant
  const preferredUrls =
    variant === "favicon-32"
      ? [s.faviconUrl, s.logoUrl, s.logoDarkUrl]
      : [s.logoUrl, s.faviconUrl, s.logoDarkUrl];

  let localSourcePath: string | null = null;
  let usedDarkLogoOnly = false;
  for (const candidate of preferredUrls) {
    const resolved = resolveSafeLocalImagePath(candidate);
    if (resolved) {
      localSourcePath = resolved;
      usedDarkLogoOnly = candidate === s.logoDarkUrl && !s.logoUrl && !s.faviconUrl;
      break;
    }
  }

  if (sharp) {
    try {
      if (localSourcePath) {
        // Maskable icons require 10-15% safe zone padding on all sides (inner box = 68% of canvas)
        const innerSize = maskable
          ? Math.round(size * 0.68)
          : variant === "favicon-32"
            ? Math.round(size * 0.90)
            : Math.round(size * 0.84);
        const padTotal = size - innerSize;
        const padTop = Math.floor(padTotal / 2);
        const padBottom = padTotal - padTop;
        const padLeft = Math.floor(padTotal / 2);
        const padRight = padTotal - padLeft;

        const bgHex = usedDarkLogoOnly
          ? /^#[0-9a-fA-F]{6}$/.test(String(s.primaryColor || ""))
            ? s.primaryColor.trim()
            : "#143627"
          : "#ffffff";

        const resizedLogo = await sharp(localSourcePath)
          .ensureAlpha()
          .resize(innerSize, innerSize, {
            fit: "contain",
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          })
          .png()
          .toBuffer();

        const composed = await sharp({
          create: {
            width: size,
            height: size,
            channels: 4,
            background: bgHex,
          },
        })
          .composite([{ input: resizedLogo, top: padTop, left: padLeft }])
          .flatten({ background: bgHex })
          .png({ compressionLevel: 9 })
          .toBuffer();

        const entry: PwaIconCacheEntry = { buffer: composed, contentType: "image/png" };
        setIconCache(cacheKey, entry);
        return entry;
      }

      // No custom logo uploaded yet for non-OSL party -> rasterize crisp party monogram SVG to PNG
      const svg = buildPartyMonogramSvg(s, size, maskable);
      const pngBuffer = await sharp(Buffer.from(svg, "utf-8"))
        .resize(size, size)
        .png({ compressionLevel: 9 })
        .toBuffer();

      const entry: PwaIconCacheEntry = { buffer: pngBuffer, contentType: "image/png" };
      setIconCache(cacheKey, entry);
      return entry;
    } catch (err) {
      console.warn(`[PWA-ICON] Fout bij genereren van ${variant} PNG icoon:`, err);
    }
  }

  // Fallback if sharp failed: return SVG monogram (never leak OSL logo for another party)
  if (!isOsl) {
    const svg = buildPartyMonogramSvg(s, size, maskable);
    return { buffer: Buffer.from(svg, "utf-8"), contentType: "image/svg+xml" };
  }

  const fallbackPath = resolveSafeLocalImagePath(`/${STATIC_OSL_ICON_FILES[variant]}`);
  if (fallbackPath) {
    return { buffer: fs.readFileSync(fallbackPath), contentType: "image/png" };
  }
  return null;
}

/**
 * Dynamically renders the SVG icon (/icon.svg) for browser tabs matching the active party.
 */
export async function renderDynamicPwaIconSvg(
  settingsInput?: PublicPartySettings
): Promise<PwaIconCacheEntry> {
  const s = settingsInput || getEffectivePartySettings();
  const isOsl = isDefaultOslParty(s);
  const hasCustomLogo = Boolean(
    String(s.logoUrl || "").trim() ||
      String(s.logoDarkUrl || "").trim() ||
      String(s.faviconUrl || "").trim()
  );

  if (isOsl && !hasCustomLogo) {
    const staticSvg = resolveSafeLocalImagePath("/icon.svg");
    if (staticSvg) {
      return { buffer: fs.readFileSync(staticSvg), contentType: "image/svg+xml; charset=utf-8" };
    }
  }

  const pngEntry = await renderDynamicPwaIconPng("512", s);
  if (pngEntry && pngEntry.contentType === "image/png") {
    const b64 = pngEntry.buffer.toString("base64");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <clipPath id="partyRounded">
      <rect x="0" y="0" width="512" height="512" rx="96" ry="96" />
    </clipPath>
  </defs>
  <image href="data:image/png;base64,${b64}" x="0" y="0" width="512" height="512" clip-path="url(#partyRounded)" preserveAspectRatio="xMidYMid meet" />
</svg>`;
    return { buffer: Buffer.from(svg, "utf-8"), contentType: "image/svg+xml; charset=utf-8" };
  }

  const monogram = buildPartyMonogramSvg(s, 512, false);
  return { buffer: Buffer.from(monogram, "utf-8"), contentType: "image/svg+xml; charset=utf-8" };
}
