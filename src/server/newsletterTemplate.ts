import fs from "fs";
import path from "path";
import { getEffectivePartySettings } from "./partySettingsService.js";

// Newsletter HTML & Text Template Generator
// Inspired by official political newsletters (clean single-column container, clear media blocks, CTAs and unsubscribe footer)

export interface NewsletterItem {
  id: string;
  type: "news" | "video" | "event" | "custom";
  sourceId?: string;
  title: string;
  subtitle?: string;
  text: string;
  imageUrl?: string;
  buttonText?: string;
  buttonUrl?: string;
  buttonColor?: string;
  dateLabel?: string;
}

export interface NewsletterData {
  id?: string;
  subject: string;
  preheader?: string;
  bannerUrl?: string;
  introTitle?: string;
  introText: string;
  ctaButtonText?: string;
  ctaButtonUrl?: string;
  ctaButtonColor?: string;
  items: NewsletterItem[];
  footerNote?: string;
}

function escapeHtml(str?: string): string {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatParagraphs(text?: string): string {
  if (!text) return "";
  // Check if it's already HTML
  if (text.includes("<p>") || text.includes("<br")) {
    return text;
  }
  return text
    .split(/\n\s*\n/)
    .filter(Boolean)
    .map(p => `<p style="margin: 0 0 12px 0; line-height: 155%;">${escapeHtml(p).replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

function resolveUrl(url: string | undefined, baseUrl: string): string {
  if (!url) return baseUrl;
  if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:")) {
    return url;
  }
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const cleanPath = url.startsWith("/") ? url : `/${url}`;
  return `${cleanBase}${cleanPath}`;
}

function parseHex(hex: string, fallback = { r: 20, g: 54, b: 39 }) {
  const clean = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function shadeHex(hex: string, factor: number): string {
  const { r, g, b } = parseHex(hex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r * factor).toString(16).padStart(2, "0")}${clamp(g * factor).toString(16).padStart(2, "0")}${clamp(b * factor).toString(16).padStart(2, "0")}`;
}

function tintHex(hex: string, amount: number): string {
  const { r, g, b } = parseHex(hex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${clamp(r + (255 - r) * amount).toString(16).padStart(2, "0")}${clamp(g + (255 - g) * amount).toString(16).padStart(2, "0")}${clamp(b + (255 - b) * amount).toString(16).padStart(2, "0")}`;
}

function isLegacyOslBanner(url?: string): boolean {
  if (!url) return false;
  const low = url.trim().toLowerCase();
  return (
    low === "/assets/hero-banner.jpg" ||
    low.endsWith("/assets/hero-banner.jpg") ||
    low.includes("steenwijk-aerial") ||
    low.includes("markt-steenwijk")
  );
}

function resolvePublicDomain(baseUrl: string | undefined, contactEmail: string, isOsl: boolean): string {
  if (baseUrl) {
    try {
      const parsed = new URL(baseUrl);
      if (parsed.hostname && !["localhost", "127.0.0.1", "0.0.0.0"].includes(parsed.hostname)) {
        return parsed.hostname.toLowerCase();
      }
    } catch {
      // ignore invalid URL
    }
  }
  const envDomain = (process.env.PRIMARY_DOMAIN || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (envDomain && (isOsl || !envDomain.includes("onafhankelijksteenwijkerland"))) {
    return envDomain;
  }
  const emailDomain = contactEmail.includes("@") ? contactEmail.split("@")[1].trim().toLowerCase() : "";
  if (emailDomain && (isOsl || !emailDomain.includes("onafhankelijksteenwijkerland"))) {
    return emailDomain;
  }
  return isOsl ? "onafhankelijksteenwijkerland.nl" : "lokaal-portaal.nl";
}

function getNewsletterBrand(baseUrl?: string) {
  const party = getEffectivePartySettings();
  const name = party.partyName;
  const shortName = party.partyShortName;
  const label = shortName ? `${name} (${shortName})` : name;
  const tagline = party.slogan;
  const address = party.postalAddress;
  const isOsl =
    name.toLowerCase().includes("steenwijkerland") ||
    (party.municipalityName || "").toLowerCase().includes("steenwijkerland");
  const domain = resolvePublicDomain(baseUrl, party.contactEmail || "", isOsl);
  const primaryColor = party.primaryColor || "#143627";
  const accentColor = party.accentColor || "#EAB308";
  const pageBg = shadeHex(primaryColor, 0.52);
  const headerBg = shadeHex(primaryColor, 0.72);
  const borderColor = tintHex(primaryColor, 0.14);
  const linkBtnBg = tintHex(primaryColor, 0.08);
  const logoUrl = (party.logoDarkUrl || party.logoUrl || "").trim();
  const heroBackgroundUrl = (party.heroBackgroundUrl || "").trim();
  return {
    name,
    shortName,
    label,
    tagline,
    address,
    domain,
    primaryColor,
    accentColor,
    pageBg,
    headerBg,
    borderColor,
    linkBtnBg,
    logoUrl,
    heroBackgroundUrl,
    isOsl,
  };
}

function resolveEffectiveBanner(
  newsletter: NewsletterData,
  brand: ReturnType<typeof getNewsletterBrand>
): string {
  const explicitBanner = (newsletter.bannerUrl || "").trim();
  if (explicitBanner && (brand.isOsl || !isLegacyOslBanner(explicitBanner))) {
    return explicitBanner;
  }
  if (brand.heroBackgroundUrl && (brand.isOsl || !isLegacyOslBanner(brand.heroBackgroundUrl))) {
    return brand.heroBackgroundUrl;
  }
  return brand.isOsl ? "/assets/hero-banner.jpg" : "";
}

export function generateNewsletterHtml(
  newsletter: NewsletterData,
  recipientEmail: string,
  baseUrl: string,
  unsubscribeToken: string,
  options?: { imageCids?: Record<string, string> }
): string {
  const brand = getNewsletterBrand(baseUrl);
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const unsubscribeUrl = `${cleanBase}/nieuwsbrief/afmelden?email=${encodeURIComponent(recipientEmail)}&token=${encodeURIComponent(unsubscribeToken)}`;
  const effectiveBanner = resolveEffectiveBanner(newsletter, brand);
  const resolvedBannerUrl = options?.imageCids?.["banner"]
    ? `cid:${options.imageCids["banner"]}`
    : effectiveBanner
      ? resolveUrl(effectiveBanner, cleanBase)
      : "";
  const resolvedLogoUrl = options?.imageCids?.["logo"]
    ? `cid:${options.imageCids["logo"]}`
    : brand.logoUrl
      ? resolveUrl(brand.logoUrl, cleanBase)
      : "";
  const goldColor = brand.accentColor;
  const cardBgColor = brand.primaryColor;
  const primaryCtaColor = newsletter.ctaButtonColor || goldColor;

  return `<!DOCTYPE HTML PUBLIC "-//W3C//DTD XHTML 1.0 Transitional //EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="nl" style="line-height: inherit;">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="x-apple-disable-message-reformatting">
  <!--[if !mso]><!--><meta http-equiv="X-UA-Compatible" content="IE=edge"><!--<![endif]-->
  <title>${escapeHtml(newsletter.subject)}</title>
  <style type="text/css">
    body { margin: 0; padding: 0; -webkit-text-size-adjust: 100%; background-color: ${brand.pageBg}; color: #f3efe6; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
    table, td, tr { border-collapse: collapse; vertical-align: top; }
    p { margin: 0 0 12px 0; }
    a { color: ${goldColor}; text-decoration: underline; }
    @media only screen and (max-width: 600px) {
      .email-container { width: 100% !important; max-width: 100% !important; }
      .content-padding { padding: 18px 16px !important; }
      .mobile-button { width: 100% !important; display: block !important; text-align: center !important; }
      .item-img { max-height: 220px !important; object-fit: cover !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: ${brand.pageBg}; color: #f3efe6;">
  <!-- Preheader snippet for email client preview -->
  <div style="display: none !important; visibility: hidden; mso-hide: all; font-size: 1px; color: ${brand.pageBg}; line-height: 1px; max-height: 0px; max-width: 0px; opacity: 0; overflow: hidden;">
    ${escapeHtml(newsletter.preheader || newsletter.subject)}
  </div>

  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background-color: ${brand.pageBg}; margin: 0 auto; table-layout: fixed;">
    <tbody>
      <tr>
        <td align="center" style="padding: 20px 10px 40px 10px;">
          <!-- Main Card Container -->
          <table role="presentation" cellpadding="0" cellspacing="0" width="100%" class="email-container" style="max-width: 580px; background-color: ${cardBgColor}; border-radius: 8px; overflow: hidden; box-shadow: 0 10px 30px rgba(0,0,0,0.5); border: 1px solid ${brand.borderColor};">
            <tbody>

              <!-- Header Bar with Accent -->
              <tr>
                <td style="background-color: ${brand.headerBg}; padding: 14px 24px; border-bottom: 2px solid ${goldColor};">
                  <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
                    <tr>
                      <td style="color: #ffffff; font-family: Georgia, serif; font-size: 20px; font-weight: bold; letter-spacing: 0.5px; vertical-align: middle;">
                        <a href="${cleanBase}" target="_blank" style="color: #ffffff; text-decoration: none; display: inline-flex; align-items: center; gap: 10px;">
                          ${resolvedLogoUrl ? `<img src="${resolvedLogoUrl}" alt="${escapeHtml(brand.name)}" style="height: 32px; max-width: 140px; width: auto; display: inline-block; vertical-align: middle; margin-right: 10px; border: 0;" />` : ""}
                          <span style="vertical-align: middle;">${escapeHtml(brand.name)}</span>
                        </a>
                      </td>
                      <td align="right" style="color: ${goldColor}; font-size: 11px; text-transform: uppercase; letter-spacing: 1.5px; font-weight: bold; vertical-align: middle;">
                        ${escapeHtml(brand.shortName)}
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>

              ${resolvedBannerUrl ? `
              <!-- Header Hero Banner -->
              <tr>
                <td style="padding: 0; background-color: ${brand.headerBg}; text-align: center;">
                  <a href="${cleanBase}" target="_blank" style="display: block; text-decoration: none;">
                    <img src="${resolvedBannerUrl}" alt="${escapeHtml(brand.label)}" style="display: block; width: 100%; max-width: 580px; height: auto; border: 0; margin: 0 auto;" />
                  </a>
                </td>
              </tr>
              ` : ""}

              <!-- Intro Section -->
              <tr>
                <td class="content-padding" style="padding: 28px 24px 24px 24px; background-color: ${cardBgColor};">
                  ${newsletter.introTitle ? `
                    <h1 style="margin: 0 0 16px 0; font-family: Georgia, serif; font-size: 23px; font-weight: bold; color: #ffffff; line-height: 130%;">
                      ${escapeHtml(newsletter.introTitle)}
                    </h1>
                  ` : ''}

                  <div style="font-size: 15px; line-height: 165%; color: #e2e8f0;">
                    ${formatParagraphs(newsletter.introText)}
                  </div>

                  ${newsletter.ctaButtonText && newsletter.ctaButtonUrl ? `
                    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin-top: 22px; margin-bottom: 6px;">
                      <tr>
                        <td align="center">
                          <a href="${resolveUrl(newsletter.ctaButtonUrl, cleanBase)}" target="_blank" class="mobile-button" style="display: block; box-sizing: border-box; width: 100%; background-color: ${primaryCtaColor}; color: #0a130e; text-decoration: none; padding: 13px 28px; font-size: 14px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.8px; border-radius: 4px; text-align: center; border: 1px solid ${goldColor};">
                            ${escapeHtml(newsletter.ctaButtonText)}
                          </a>
                        </td>
                      </tr>
                    </table>
                  ` : ''}
                </td>
              </tr>

              <!-- Dynamic Content Items (Nieuws, Videos, Evenementen) -->
              ${newsletter.items && newsletter.items.length > 0 ? newsletter.items.map((item, index) => {
                const cidKey = `item_${index}`;
                const itemImg = options?.imageCids?.[cidKey]
                  ? `cid:${options.imageCids[cidKey]}`
                  : (item.imageUrl ? resolveUrl(item.imageUrl, cleanBase) : "");
                const btnLink = resolveUrl(item.buttonUrl || cleanBase, cleanBase);

                // Color matching the configured party theme
                let badgeBg = brand.headerBg;
                let badgeColor = goldColor;
                let badgeBorder = brand.borderColor;
                const badgeText = item.type === "video" ? "VIDEO" : item.type === "event" ? "AGENDA EVENEMENT" : "NIEUWS";

                if (item.type === "video") {
                  badgeBg = "#2a1515";
                  badgeColor = "#f87171";
                  badgeBorder = "#4a2424";
                } else if (item.type === "event") {
                  badgeBg = "#2a2414";
                  badgeColor = goldColor;
                  badgeBorder = "#4d3e1b";
                }

                const isGoldBtn =
                  !item.buttonColor ||
                  item.buttonColor === "#c6a858" ||
                  item.buttonColor === "#EAB308" ||
                  item.buttonColor.toLowerCase() === goldColor.toLowerCase() ||
                  item.buttonColor.includes("gold");
                const btnBgStyle = isGoldBtn
                  ? `background-color: ${goldColor}; color: ${cardBgColor}; border: 1px solid ${goldColor};`
                  : `background-color: ${brand.linkBtnBg}; color: #f5f3ec; border: 1px solid ${goldColor};`;

                return `
                  <!-- Item Divider -->
                  <tr>
                    <td style="padding: 0 24px;">
                      <div style="border-top: 1px solid ${brand.borderColor}; margin: 8px 0 22px 0;"></div>
                    </td>
                  </tr>

                  <!-- Item ${index + 1} Content -->
                  <tr>
                    <td class="content-padding" style="padding: 0 24px 26px 24px;">
                      ${itemImg ? `
                        <div style="margin-bottom: 16px; text-align: center;">
                          <a href="${btnLink}" target="_blank" style="display: block; text-decoration: none;">
                            <img src="${itemImg}" alt="${escapeHtml(item.title)}" class="item-img" style="display: block; width: 100%; max-width: 532px; height: auto; border-radius: 6px; border: 1px solid ${brand.borderColor}; margin: 0 auto;" />
                          </a>
                        </div>
                      ` : ''}

                      <div style="margin-bottom: 8px;">
                        <span style="display: inline-block; background-color: ${badgeBg}; color: ${badgeColor}; border: 1px solid ${badgeBorder}; padding: 3px 8px; border-radius: 3px; font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; margin-right: 8px;">
                          ${badgeText}
                        </span>
                        ${(item.dateLabel || item.subtitle) ? `
                          <span style="font-size: 11px; font-weight: 600; color: ${goldColor}; letter-spacing: 0.3px;">
                            ${escapeHtml(item.dateLabel || item.subtitle)}
                          </span>
                        ` : ''}
                      </div>

                      <h2 style="margin: 0 0 10px 0; font-family: Georgia, serif; font-size: 20px; font-weight: bold; color: #ffffff; line-height: 135%;">
                        <a href="${btnLink}" target="_blank" style="color: #ffffff; text-decoration: none;">
                          ${escapeHtml(item.title)}
                        </a>
                      </h2>

                      <div style="font-size: 14.5px; line-height: 160%; color: #dbe4e0; margin-bottom: 16px;">
                        ${formatParagraphs(item.text)}
                      </div>

                      ${item.buttonText ? `
                        <table role="presentation" cellpadding="0" cellspacing="0">
                          <tr>
                            <td>
                              <a href="${btnLink}" target="_blank" style="display: inline-block; ${btnBgStyle} text-decoration: none; padding: 11px 22px; font-size: 13px; font-weight: 700; border-radius: 4px; letter-spacing: 0.3px;">
                                ${escapeHtml(item.buttonText)} &rarr;
                              </a>
                            </td>
                          </tr>
                        </table>
                      ` : ''}
                    </td>
                  </tr>
                `;
              }).join("") : ''}

              <!-- Social Media & Website Navigation -->
              <tr>
                <td style="background-color: ${brand.headerBg}; padding: 26px 24px; text-align: center; border-top: 1px solid ${brand.borderColor};">
                  <div style="font-family: Georgia, serif; font-size: 17px; color: #ffffff; margin-bottom: 4px; font-weight: bold;">
                    ${escapeHtml(brand.label)}
                  </div>
                  <div style="font-size: 12px; color: #cbd5e1; margin-bottom: 18px;">
                    ${escapeHtml(brand.tagline)}
                  </div>

                  <!-- Quick Links in signature theme -->
                  <table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin: 0 auto 18px auto;">
                    <tr>
                      <td style="padding: 0 5px;">
                        <a href="${cleanBase}" target="_blank" style="display: inline-block; background-color: ${brand.linkBtnBg}; color: #e2ede6; border: 1px solid ${brand.borderColor}; padding: 7px 14px; border-radius: 4px; font-size: 12px; text-decoration: none; font-weight: 600;">
                          Website
                        </a>
                      </td>
                      <td style="padding: 0 5px;">
                        <a href="${cleanBase}/nieuws" target="_blank" style="display: inline-block; background-color: ${brand.linkBtnBg}; color: #e2ede6; border: 1px solid ${brand.borderColor}; padding: 7px 14px; border-radius: 4px; font-size: 12px; text-decoration: none; font-weight: 600;">
                          Nieuws
                        </a>
                      </td>
                      <td style="padding: 0 5px;">
                        <a href="${cleanBase}/agenda" target="_blank" style="display: inline-block; background-color: ${brand.linkBtnBg}; color: #e2ede6; border: 1px solid ${brand.borderColor}; padding: 7px 14px; border-radius: 4px; font-size: 12px; text-decoration: none; font-weight: 600;">
                          Agenda
                        </a>
                      </td>
                      <td style="padding: 0 5px;">
                        <a href="${cleanBase}/doneren" target="_blank" style="display: inline-block; background-color: ${goldColor}; color: ${cardBgColor}; border: 1px solid ${goldColor}; padding: 7px 14px; border-radius: 4px; font-size: 12px; text-decoration: none; font-weight: bold;">
                          Doneren
                        </a>
                      </td>
                    </tr>
                  </table>

                  <!-- Footer divider -->
                  <div style="border-top: 1px solid ${brand.borderColor}; margin: 18px auto; max-width: 480px;"></div>

                  <!-- Unsubscribe and Legal Text -->
                  <p style="font-size: 11px; line-height: 150%; color: #cbd5e1; margin: 0 0 10px 0;">
                    U ontvangt deze e-mail op <strong>${escapeHtml(recipientEmail)}</strong> als abonnee van ${escapeHtml(brand.label)}.
                  </p>

                  <p style="font-size: 12px; margin: 0; color: #e2e8f0;">
                    Wilt u deze nieuwsbrief niet meer ontvangen? 
                    <a href="${unsubscribeUrl}" target="_blank" style="color: ${goldColor}; text-decoration: underline; font-weight: bold;">
                      Meld u hier direct af
                    </a>.
                  </p>
                </td>
              </tr>

            </tbody>
          </table>
          <!-- End Inner Card -->
        </td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;
}

export function generateNewsletterText(
  newsletter: NewsletterData,
  recipientEmail: string,
  baseUrl: string,
  unsubscribeToken: string
): string {
  const brand = getNewsletterBrand(baseUrl);
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const unsubscribeUrl = `${cleanBase}/nieuwsbrief/afmelden?email=${encodeURIComponent(recipientEmail)}&token=${encodeURIComponent(unsubscribeToken)}`;

  let text = `${brand.label.toUpperCase()}\n`;
  text += `${newsletter.subject}\n`;
  text += `===============================================\n\n`;

  if (newsletter.introTitle) {
    text += `${newsletter.introTitle}\n\n`;
  }

  text += `${newsletter.introText.replace(/<[^>]+>/g, "")}\n\n`;

  if (newsletter.ctaButtonText && newsletter.ctaButtonUrl) {
    text += `>> ${newsletter.ctaButtonText}: ${resolveUrl(newsletter.ctaButtonUrl, cleanBase)}\n\n`;
  }

  if (newsletter.items && newsletter.items.length > 0) {
    newsletter.items.forEach((item, idx) => {
      text += `-----------------------------------------------\n`;
      text += `${idx + 1}. ${item.title.toUpperCase()}\n`;
      if (item.dateLabel || item.subtitle) {
        text += `[${item.dateLabel || item.subtitle}]\n`;
      }
      text += `\n${item.text.replace(/<[^>]+>/g, "")}\n\n`;
      if (item.buttonText) {
        text += `>> ${item.buttonText}: ${resolveUrl(item.buttonUrl || cleanBase, cleanBase)}\n\n`;
      }
    });
  }

  text += `===============================================\n`;
  text += `U ontvangt deze e-mail (${recipientEmail}) als abonnee van ${brand.label}.\n`;
  text += `Afmelden kan direct via deze link:\n${unsubscribeUrl}\n\n`;
  text += `${brand.name}${brand.address ? ` - ${brand.address}` : ""}\n`;

  return text;
}

export interface NewsletterDispatchPackage {
  html: string;
  text: string;
  attachments: Array<{
    filename: string;
    path: string;
    cid: string;
    contentType?: string;
  }>;
}

/**
 * Prepares the newsletter for email sending.
 * Embedded images are attached as CID (Content-ID) inline attachments,
 * ensuring they render immediately and reliably in Yahoo Mail, Gmail, Outlook,
 * Apple Mail and other email clients without requiring external server network calls
 * or being blocked by authentication/firewalls/mixed-content policies.
 */
export function prepareNewsletterForDispatch(
  newsletter: NewsletterData,
  recipientEmail: string,
  baseUrl: string,
  unsubscribeToken: string,
  publicDir: string
): NewsletterDispatchPackage {
  const attachments: Array<{ filename: string; path: string; cid: string; contentType?: string }> = [];
  const imageCids: Record<string, string> = {};
  const resolvedPublicRoot = path.resolve(publicDir);

  const resolveLocalFile = (urlOrPath?: string): string | null => {
    if (!urlOrPath) return null;
    const stripped = urlOrPath.split("?")[0].split("#")[0].trim();
    let rel: string | null = null;
    if (stripped.includes("/assets/")) {
      rel = "assets/" + stripped.split("/assets/")[1];
    } else if (stripped.includes("/uploads/")) {
      rel = "uploads/" + stripped.split("/uploads/")[1];
    } else if (stripped.startsWith("/")) {
      rel = stripped.replace(/^\/+/, "");
    }
    if (rel) {
      const full = path.resolve(resolvedPublicRoot, rel);
      if (!full.startsWith(resolvedPublicRoot + path.sep)) return null;
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    }
    return null;
  };

  const brand = getNewsletterBrand(baseUrl);

  // 0. Party Logo (if configured in Partij-instellingen)
  if (brand.logoUrl) {
    const logoCid = `party_logo@${brand.domain}`;
    const logoLocal = resolveLocalFile(brand.logoUrl);
    if (logoLocal) {
      attachments.push({
        filename: path.basename(logoLocal),
        path: logoLocal,
        cid: logoCid,
      });
      imageCids["logo"] = logoCid;
    } else if (brand.logoUrl.startsWith("http://") || brand.logoUrl.startsWith("https://")) {
      attachments.push({
        filename: "party-logo.png",
        path: brand.logoUrl,
        cid: logoCid,
      });
      imageCids["logo"] = logoCid;
    }
  }

  // 1. Header Banner (respects uploaded party heroBackgroundUrl; never attaches OSL hero-banner.jpg for non-OSL parties)
  const bannerRaw = resolveEffectiveBanner(newsletter, brand);
  if (bannerRaw) {
    const bannerLocal =
      resolveLocalFile(bannerRaw) ||
      (brand.isOsl ? resolveLocalFile("/assets/hero-banner.jpg") : null);
    if (bannerLocal && fs.existsSync(bannerLocal)) {
      const bannerCid = `banner_header@${brand.domain}`;
      attachments.push({
        filename: path.basename(bannerLocal),
        path: bannerLocal,
        cid: bannerCid,
      });
      imageCids["banner"] = bannerCid;
    } else if (bannerRaw.startsWith("http://") || bannerRaw.startsWith("https://")) {
      const bannerCid = `banner_header@${brand.domain}`;
      attachments.push({
        filename: "hero-banner.jpg",
        path: bannerRaw,
        cid: bannerCid,
      });
      imageCids["banner"] = bannerCid;
    }
  }

  // 2. Newsletter items
  if (newsletter.items && newsletter.items.length > 0) {
    newsletter.items.forEach((item, index) => {
      if (!item.imageUrl) return;
      const cid = `item_${index}_thumb@${brand.domain}`;
      const localPath = resolveLocalFile(item.imageUrl);
      if (localPath && fs.existsSync(localPath)) {
        attachments.push({
          filename: path.basename(localPath),
          path: localPath,
          cid,
        });
        imageCids[`item_${index}`] = cid;
      } else if (item.imageUrl.startsWith("http://") || item.imageUrl.startsWith("https://")) {
        // Remote images (e.g. YouTube thumbnail or CDN URL) - Nodemailer will fetch & inline with CID
        attachments.push({
          filename: `item-${index}-thumb.jpg`,
          path: item.imageUrl,
          cid,
        });
        imageCids[`item_${index}`] = cid;
      }
    });
  }

  const html = generateNewsletterHtml(newsletter, recipientEmail, baseUrl, unsubscribeToken, { imageCids });
  const text = generateNewsletterText(newsletter, recipientEmail, baseUrl, unsubscribeToken);

  return { html, text, attachments };
}
