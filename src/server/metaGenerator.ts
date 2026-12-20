import fs from "fs";
import path from "path";
import { BUURTKAART_43_WIJKEN, LEGACY_SLUG_MAP } from "../data/defaultWijken.js";
import { DEFAULT_FRACTIELEDEN } from "../data/fractieleden.js";
import { hoofdstukken } from "../data/partijprogramma.js";
import { DEFAULT_VIDEO_STANDPUNTEN } from "./siteSnapshotCache.js";
import { getEffectivePartySettings, isDefaultOslParty } from "./partySettingsService.js";
import { getPwaBrandSignature } from "./pwaManifestService.js";

export interface PageMetadata {
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  ogImageType?: string;
  ogImageWidth?: number;
  ogImageHeight?: number;
  ogImageAlt?: string;
  ogType: string;
  canonicalUrl: string;
  preloadImage?: string;
  keywords?: string;
  author?: string;
  publishedTime?: string;
  modifiedTime?: string;
  structuredData?: object;
  semanticHtml?: string;
  robots?: string;
}

const DEFAULT_OSL_IMAGE_PATH = "/8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp";
const DEFAULT_OSL_IMAGE = "https://onafhankelijksteenwijkerland.nl/8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp";
const DEFAULT_OSL_TITLE = "Onafhankelijk Steenwijkerland (OSL) | Lokale Politiek Steenwijkerland";
const DEFAULT_OSL_DESC =
  "Officiële website en ledenportaal van politieke partij Onafhankelijk Steenwijkerland (OSL) in Steenwijkerland met nieuws, fractieleden, agenda, standpunten en wijkpagina's.";

function getProvinceIsoRegion(provinceName?: string, provider?: string): string {
  const norm = String(provinceName || "").trim().toLowerCase();
  if (norm.includes("drenthe") || provider === "drenthe_go") return "NL-DR";
  if (norm.includes("overijssel") || provider === "overijssel_notubiz") return "NL-OV";
  if (norm.includes("fries") || norm.includes("frysl")) return "NL-FR";
  if (norm.includes("groning")) return "NL-GR";
  if (norm.includes("gelderland")) return "NL-GE";
  if (norm.includes("flevoland")) return "NL-FL";
  if (norm.includes("utrecht")) return "NL-UT";
  if (norm.includes("noord-holland")) return "NL-NH";
  if (norm.includes("zuid-holland")) return "NL-ZH";
  if (norm.includes("zeeland")) return "NL-ZE";
  if (norm.includes("brabant")) return "NL-NB";
  if (norm.includes("limburg")) return "NL-LI";
  return "NL-OV";
}

function slugifySeo(text?: string): string {
  if (!text || typeof text !== "string") return "";
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function stripHtml(html?: string): string {
  if (!html) return "";
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(text: string, maxLen = 150): string {
  if (text.length <= maxLen) return text;
  const cut = text.substring(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 0 ? cut.substring(0, lastSpace) : cut) + "...";
}

function resolveImageUrl(baseUrl: string, imgPath?: string, fallbackUrl?: string): string {
  const isLocalOnly =
    baseUrl.includes("localhost") ||
    baseUrl.includes("127.0.0.1") ||
    baseUrl.includes("0.0.0.0");
  const effectiveBase = isLocalOnly ? "https://onafhankelijksteenwijkerland.nl" : baseUrl;
  const resolvedFallback = fallbackUrl || `${effectiveBase}${DEFAULT_OSL_IMAGE_PATH}`;

  if (!imgPath) {
    return resolvedFallback;
  }

  if (imgPath.startsWith("http://") || imgPath.startsWith("https://")) {
    if (
      imgPath.endsWith(".webp") &&
      !imgPath.includes("8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp") &&
      (imgPath.includes("onafhankelijksteenwijkerland.nl") || imgPath.includes("lijstvanandel.nl"))
    ) {
      return imgPath.replace(/\.webp$/i, ".jpg");
    }
    return imgPath;
  }

  let cleanPath = imgPath.startsWith("/") ? imgPath : `/${imgPath}`;
  if (cleanPath === DEFAULT_OSL_IMAGE_PATH) {
    return `${effectiveBase}${DEFAULT_OSL_IMAGE_PATH}`;
  }
  // WhatsApp & certain crawlers do not unfurl arbitrary .webp thumbnails. Convert to corresponding .jpg or .png if present
  if (cleanPath.endsWith(".webp")) {
    const jpgCandidate = cleanPath.replace(/\.webp$/i, ".jpg");
    const pngCandidate = cleanPath.replace(/\.webp$/i, ".png");
    if (
      fs.existsSync(path.join(process.cwd(), "public", jpgCandidate)) ||
      fs.existsSync(path.join(process.cwd(), "dist", jpgCandidate))
    ) {
      cleanPath = jpgCandidate;
    } else if (
      fs.existsSync(path.join(process.cwd(), "public", pngCandidate)) ||
      fs.existsSync(path.join(process.cwd(), "dist", pngCandidate))
    ) {
      cleanPath = pngCandidate;
    } else if (!cleanPath.startsWith("/uploads/")) {
      return resolvedFallback;
    }
  }

  return `${effectiveBase}${cleanPath}`;
}

function extractVideoEmbedUrl(videoUrl?: string): string | null {
  if (!videoUrl || typeof videoUrl !== "string") return null;
  const trimmed = videoUrl.trim();
  const ytMatch = trimmed.match(
    /(?:youtube\.com\/(?:[^/\n\s]+\/\S+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=|shorts\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i
  );
  if (ytMatch && ytMatch[1]) {
    return `https://www.youtube.com/embed/${ytMatch[1]}`;
  }
  const vimeoMatch = trimmed.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vimeoMatch && vimeoMatch[1]) {
    return `https://player.vimeo.com/video/${vimeoMatch[1]}`;
  }
  return null;
}

function toIsoDateString(rawDate?: string): string {
  if (!rawDate) return new Date().toISOString();
  const parsed = new Date(rawDate);
  if (!isNaN(parsed.getTime())) {
    return parsed.toISOString();
  }
  return new Date().toISOString();
}

export function getPageMetadata(urlPath: string, host: string, db: Record<string, any>): PageMetadata {
  const party = getEffectivePartySettings();
  const isOsl = isDefaultOslParty(party);
  const partyName = String(party.partyName || "").trim() || "Onafhankelijk Steenwijkerland";
  const partyShort = String(party.partyShortName || "").trim() || (isOsl ? "OSL" : partyName);
  const partyLabel =
    partyShort && partyShort.toLowerCase() !== partyName.toLowerCase()
      ? `${partyName} (${partyShort})`
      : partyName;
  const municipality = String(party.municipalityName || "").trim() || "Steenwijkerland";
  const provinceName =
    String(party.provinceName || "").trim() ||
    (party.provinceProvider === "drenthe_go" ? "Drenthe" : "Overijssel");
  const slogan =
    String(party.slogan || "").trim() ||
    (isOsl ? "Voor de inwoners van Steenwijkerland" : `Voor alle inwoners van ${municipality}`);
  const contactEmail =
    String(party.contactEmail || "").trim() ||
    (isOsl ? "fractie@onafhankelijksteenwijkerland.nl" : "");

  const cleanHost = (host || "").split(",")[0].trim().split(":")[0].toLowerCase();
  const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  const isLocal = cleanHost.includes("localhost") || cleanHost.includes("127.0.0.1") || cleanHost.includes("0.0.0.0");
  const isPreview =
    cleanHost.includes("preview.ai-studio.app") ||
    cleanHost.includes("web.app") ||
    cleanHost.includes("lovable.app") ||
    cleanHost.includes("run.app");
  const isAliasDomain =
    isOsl &&
    (cleanHost === `www.${primaryDomain}` ||
      cleanHost.includes("scientiarum.nl") ||
      cleanHost.includes("lijstvanandel.nl"));
  const effectiveHost = isLocal || isPreview || isAliasDomain || !cleanHost ? primaryDomain : cleanHost;
  const baseUrl = `https://${effectiveHost}`;
  const pathParts = urlPath.split("?");
  const rawPath = pathParts[0].split("#")[0];
  const cleanPath = (rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath).toLowerCase();
  const queryString = pathParts[1] ? pathParts[1].split("#")[0] : "";
  const queryParams = new URLSearchParams(queryString);
  const canonicalUrl = `${baseUrl}${cleanPath === "/" ? "" : cleanPath}`;

  const partyFallbackOg = isOsl
    ? DEFAULT_OSL_IMAGE
    : resolveImageUrl(
        baseUrl,
        party.heroBackgroundUrl || party.logoUrl || party.logoDarkUrl || "/pwa-512x512.png",
        `${baseUrl}/pwa-512x512.png`
      );
  const partyLogoUrl = isOsl
    ? `${baseUrl}/assets/osl-logo.webp`
    : resolveImageUrl(baseUrl, party.logoUrl || party.logoDarkUrl || "/pwa-512x512.png", `${baseUrl}/pwa-512x512.png`);
  const partyLogoPngUrl = isOsl ? `${baseUrl}/assets/osl-logo.png` : partyLogoUrl;

  const defaultTitle = isOsl ? DEFAULT_OSL_TITLE : `${partyLabel} | Lokale Politiek ${municipality}`;
  const defaultDesc = isOsl
    ? DEFAULT_OSL_DESC
    : `Officiële website en ledenportaal van politieke partij ${partyLabel} in ${municipality} met nieuws, fractieleden, agenda, standpunten en wijkpagina's.`;

  const activeFractieleden =
    Array.isArray(db?.fractieleden) && db.fractieleden.length > 0
      ? db.fractieleden
      : isOsl
      ? DEFAULT_FRACTIELEDEN
      : [];

  // 1. Home
  if (cleanPath === "/" || cleanPath === "") {
    const homeTitle = isOsl
      ? "Onafhankelijk Steenwijkerland (OSL) | Voor de inwoners van Steenwijkerland"
      : `${partyLabel} | ${slogan}`;
    const homeDesc = isOsl
      ? "Onafhankelijk Steenwijkerland (OSL) zet zich in voor nuchtere politiek, betaalbare woningbouw voor inwoners en behoud van dorpen en wijken in Steenwijkerland."
      : `${partyLabel} zet zich in voor betrokken lokale politiek, sterke dorpen en wijken en een direct aanspreekbare fractie in ${municipality}.`;
    const homeOgTitle = isOsl
      ? "Onafhankelijk Steenwijkerland (OSL) - Onafhankelijke Lokale Politiek"
      : `${partyLabel} - Lokale Politiek ${municipality}`;
    const homeOgDesc = isOsl
      ? "Voorrang voor lokale woningzoekenden, behoud van voorzieningen in onze dorpen en een direct aanspreekbare fractie."
      : homeDesc;
    const sameAsLinks = [party.facebookUrl, party.instagramUrl]
      .map((u) => String(u || "").trim())
      .filter((u) => u.startsWith("http://") || u.startsWith("https://"));

    const memberList = activeFractieleden.slice(0, 8).map((m: any) => ({
      "@type": "Person",
      name: m.name,
      jobTitle: m.role || m.type || "Gemeenteraadslid",
    }));

    return {
      title: homeTitle,
      description: homeDesc,
      ogTitle: homeOgTitle,
      ogDescription: homeOgDesc,
      ogImage: partyFallbackOg,
      ogImageType: partyFallbackOg.toLowerCase().endsWith(".webp")
        ? "image/webp"
        : partyFallbackOg.toLowerCase().endsWith(".png")
        ? "image/png"
        : "image/jpeg",
      ogImageWidth: isOsl ? 1024 : 1200,
      ogImageHeight: isOsl ? 1024 : 630,
      ogImageAlt: partyLabel,
      preloadImage: isOsl
        ? "/assets/steenwijk-aerial.webp"
        : party.heroBackgroundUrl?.trim() || undefined,
      ogType: "website",
      canonicalUrl,
      structuredData: {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "PoliticalParty",
            "@id": `${baseUrl}/#party`,
            name: partyName,
            alternateName: isOsl
              ? ["OSL", "Onafhankelijk Steenwijkerland (OSL)", "voorheen Lijst van Andel", "LvA"]
              : Array.from(new Set([partyShort, partyLabel].filter(Boolean))),
            url: baseUrl,
            logo: partyLogoUrl,
            image: partyFallbackOg,
            description: homeDesc,
            address: {
              "@type": "PostalAddress",
              streetAddress: isOsl ? "Vendelweg 1" : party.postalAddress || "",
              addressLocality: isOsl ? "Steenwijk" : party.mapCenterName || municipality,
              addressRegion: provinceName,
              ...(isOsl ? { postalCode: "8331 XE" } : {}),
              addressCountry: "NL",
            },
            areaServed: {
              "@type": "AdministrativeArea",
              name: municipality,
              ...(isOsl ? { sameAs: "https://nl.wikipedia.org/wiki/Steenwijkerland" } : {}),
            },
            ...(contactEmail
              ? {
                  contactPoint: {
                    "@type": "ContactPoint",
                    contactType: "fractiesecretariaat",
                    email: contactEmail,
                    availableLanguage: ["Dutch", "Nederlands"],
                  },
                }
              : {}),
            ...(memberList.length > 0 ? { member: memberList } : {}),
            ...(sameAsLinks.length > 0 ? { sameAs: sameAsLinks } : {}),
          },
          {
            "@type": "WebSite",
            "@id": `${baseUrl}/#website`,
            url: baseUrl,
            name: partyLabel,
            description: defaultDesc,
            publisher: {
              "@id": `${baseUrl}/#party`,
            },
            inLanguage: "nl-NL",
          },
        ],
      },
    };
  }

  // 2. Nieuws detail: /nieuws/:id (ondersteunt ID, slug en genormaliseerde titelslug)
  const nieuwsMatch = cleanPath.match(/^\/nieuws\/([^/?#]+)$/);
  if (nieuwsMatch) {
    let articleId = nieuwsMatch[1].toLowerCase();
    try {
      articleId = decodeURIComponent(nieuwsMatch[1]).toLowerCase();
    } catch {
      // keep raw
    }
    const article = (db?.news || []).find(
      (n: any) =>
        String(n.id).toLowerCase() === articleId ||
        (n.slug && String(n.slug).toLowerCase() === articleId) ||
        (n.title && slugifySeo(n.title) === articleId)
    );

    if (article) {
      const cleanDesc =
        truncate(stripHtml(article.excerpt || article.description || article.content || ""), 160) ||
        `${article.title} — Nieuws en onderzoek van ${partyLabel}.`;
      const rawImage = article.thumbnailUrl || article.headerUrl || article.image || article.imageUrl;
      const articleImage = resolveImageUrl(baseUrl, rawImage, partyFallbackOg);
      const title = `${article.title} | ${partyName}`;
      const rawAuthor = String(article.authorName || article.author || "").trim();
      const safeAuthor =
        !rawAuthor || rawAuthor.toLowerCase().startsWith("tempadmin") ? partyName : rawAuthor;

      return {
        title,
        description: cleanDesc,
        ogTitle: article.title,
        ogDescription: cleanDesc,
        ogImage: articleImage,
        ogImageType: "image/jpeg",
        ogImageWidth: 1200,
        ogImageHeight: 630,
        ogImageAlt: article.title,
        ogType: "article",
        canonicalUrl,
        author: safeAuthor,
        publishedTime: article.createdAt || article.date,
        modifiedTime: article.updatedAt || article.createdAt || article.date,
        structuredData: {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "NewsArticle",
              headline: article.title,
              description: cleanDesc,
              image: [articleImage],
              datePublished: article.createdAt || article.date,
              dateModified: article.updatedAt || article.createdAt || article.date,
              inLanguage: "nl-NL",
              author: {
                "@type": "Organization",
                name: safeAuthor,
                url: baseUrl,
              },
              publisher: {
                "@type": "PoliticalParty",
                name: partyName,
                logo: {
                  "@type": "ImageObject",
                  url: partyLogoPngUrl,
                },
              },
              mainEntityOfPage: {
                "@type": "WebPage",
                "@id": canonicalUrl,
              },
            },
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                {
                  "@type": "ListItem",
                  position: 1,
                  name: "Home",
                  item: baseUrl,
                },
                {
                  "@type": "ListItem",
                  position: 2,
                  name: "Nieuws",
                  item: `${baseUrl}/nieuws`,
                },
                {
                  "@type": "ListItem",
                  position: 3,
                  name: article.title,
                  item: canonicalUrl,
                },
              ],
            },
          ],
        },
      };
    }
  }

  // 3. Nieuwsoverzicht: /nieuws
  if (cleanPath === "/nieuws") {
    return {
      title: `Laatste Nieuws & Persberichten | ${partyName}`,
      description: isOsl
        ? "Blijf op de hoogte van moties, raadsvergaderingen, opinie en actueel politiek nieuws uit Steenwijk en alle omliggende kernen."
        : `Blijf op de hoogte van moties, raadsvergaderingen, opinie en actueel politiek nieuws uit ${municipality}.`,
      ogTitle: `Nieuws & Actualiteiten | ${partyLabel}`,
      ogDescription: `Actueel nieuws over lokale politiek, woningbouw, zorg en voorzieningen in de gemeente ${municipality}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  // 4. Wijken detail: /wijken-en-kernen/:slug of /wijken-en/kernen/:slug
  const wijkMatch = cleanPath.match(/^\/wijken-en[-/]kernen\/([a-zA-Z0-9_-]+)$/);
  if (wijkMatch) {
    let slug = wijkMatch[1];
    if (isOsl && LEGACY_SLUG_MAP && LEGACY_SLUG_MAP[slug]) {
      slug = LEGACY_SLUG_MAP[slug];
    }
    const allWijken = db?.wijken?.length ? db.wijken : isOsl ? BUURTKAART_43_WIJKEN : [];
    const wijk = allWijken.find((w: any) => w.slug === slug);

    if (wijk) {
      const cleanDesc = truncate(
        stripHtml(
          wijk.beschrijving ||
            `Informatie, speerpunten en nieuws voor ${wijk.naam} in de gemeente ${municipality}.`
        ),
        160
      );
      const rawWijkImg =
        (wijk.bannerUrl && wijk.bannerUrl.trim() && wijk.bannerUrl !== "/assets/hero-banner.webp"
          ? wijk.bannerUrl.trim()
          : null) ||
        (wijk.heroBannerUrl && wijk.heroBannerUrl.trim() && wijk.heroBannerUrl !== "/assets/steenwijk-aerial.webp"
          ? wijk.heroBannerUrl.trim()
          : null) ||
        wijk.bannerUrl?.trim() ||
        wijk.heroBannerUrl?.trim() ||
        (isOsl ? "/assets/steenwijk-aerial.webp" : party.heroBackgroundUrl?.trim() || "");
      const wijkImage = resolveImageUrl(baseUrl, rawWijkImg || undefined, partyFallbackOg);
      const preloadWijkBanner =
        rawWijkImg && rawWijkImg.startsWith("/assets/") && !rawWijkImg.includes("/uploads/")
          ? rawWijkImg.replace(/\.(jpg|jpeg|png)$/i, ".webp")
          : rawWijkImg || undefined;
      const title = `${wijk.naam} (${wijk.type || "Wijk/Kern"}) | ${partyName}`;

      return {
        title,
        description: cleanDesc,
        ogTitle: `${wijk.naam} - Lokale plannen & speerpunten`,
        ogDescription: cleanDesc,
        ogImage: wijkImage,
        preloadImage: preloadWijkBanner,
        ogType: "website",
        canonicalUrl,
        structuredData: {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "Place",
              name: wijk.naam,
              description: cleanDesc,
              image: wijkImage,
              address: {
                "@type": "PostalAddress",
                addressLocality: wijk.gemeente || municipality,
                addressRegion: provinceName,
                addressCountry: "NL",
              },
              containedInPlace: {
                "@type": "AdministrativeArea",
                name: `Gemeente ${municipality}`,
                ...(isOsl ? { sameAs: "https://nl.wikipedia.org/wiki/Steenwijkerland" } : {}),
              },
            },
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                {
                  "@type": "ListItem",
                  position: 1,
                  name: "Home",
                  item: baseUrl,
                },
                {
                  "@type": "ListItem",
                  position: 2,
                  name: "Wijken en Kernen",
                  item: `${baseUrl}/wijken-en-kernen`,
                },
                {
                  "@type": "ListItem",
                  position: 3,
                  name: wijk.naam,
                  item: canonicalUrl,
                },
              ],
            },
          ],
        },
      };
    }
  }

  // 5. Wijken overzicht: /wijken-en-kernen of /wijken-en/kernen
  if (cleanPath === "/wijken-en-kernen" || cleanPath === "/wijken-en/kernen") {
    return {
      title: `Wijken en Kernen in ${municipality} | ${partyName}`,
      description: isOsl
        ? "Ontdek wat Onafhankelijk Steenwijkerland (OSL) doet in jouw dorp, wijk of kern. Van Steenwijk en Tuk tot Oldemarkt, Blokzijl, Giethoorn en Vollenhove."
        : `Ontdek wat ${partyLabel} doet in jouw dorp, wijk of kern in de gemeente ${municipality}.`,
      ogTitle: `Wijken & Kernen van ${municipality} | ${partyName}`,
      ogDescription: isOsl
        ? "Lokale speerpunten en dossiers voor alle 42 kernen en wijken in onze gemeente."
        : `Lokale speerpunten en dossiers voor de wijken en kernen in de gemeente ${municipality}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
      structuredData: {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "Home",
            item: baseUrl,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: "Wijken en Kernen",
            item: canonicalUrl,
          },
        ],
      },
    };
  }

  // 6. Agenda detail: /agenda/:id
  const agendaMatch = cleanPath.match(/^\/agenda\/([a-zA-Z0-9_.-]+)$/);
  if (agendaMatch) {
    const eventId = agendaMatch[1].toLowerCase();
    const event = (db?.events || []).find(
      (e: any) =>
        String(e.id).toLowerCase() === eventId || (e.slug && e.slug.toLowerCase() === eventId)
    );

    if (event) {
      const cleanDesc = truncate(stripHtml(event.shortDescription || event.description || ""), 160);
      const rawImage =
        event.thumbnailUrl ||
        event.backgroundUrl ||
        event.headerUrl ||
        event.image ||
        event.imageUrl ||
        event.bannerUrl ||
        event.fotoUrl ||
        (isOsl ? "/assets/markt-steenwijk.jpg" : party.heroBackgroundUrl || "");
      const eventImage = `${baseUrl}/api/events/${encodeURIComponent(String(event.id))}/og-image.jpg`;
      const resolvedFallbackImage = resolveImageUrl(baseUrl, rawImage || undefined, partyFallbackOg);
      const title = `${event.title} | Agenda ${partyName}`;

      return {
        title,
        description: cleanDesc,
        ogTitle: event.title,
        ogDescription: cleanDesc,
        ogImage: eventImage,
        ogImageType: "image/jpeg",
        ogImageWidth: 1200,
        ogImageHeight: 630,
        ogImageAlt: event.title,
        ogType: "website",
        canonicalUrl,
        structuredData: {
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "Event",
              name: event.title,
              description: cleanDesc,
              startDate: event.date ? `${event.date}T${event.startTime || "19:30"}:00` : undefined,
              endDate: event.date && event.endTime ? `${event.date}T${event.endTime}:00` : undefined,
              eventStatus: event.isCancelled
                ? "https://schema.org/EventCancelled"
                : "https://schema.org/EventScheduled",
              eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
              isAccessibleForFree: true,
              offers: {
                "@type": "Offer",
                price: "0",
                priceCurrency: "EUR",
                availability: "https://schema.org/InStock",
                url: canonicalUrl,
              },
              location: {
                "@type": "Place",
                name: event.address || party.mapCenterName || municipality,
                address: {
                  "@type": "PostalAddress",
                  streetAddress: event.address || "",
                  addressLocality: municipality,
                  addressCountry: "NL",
                },
              },
              image: [eventImage, resolvedFallbackImage],
              organizer: {
                "@type": "PoliticalParty",
                name: partyName,
                url: baseUrl,
              },
            },
            {
              "@type": "BreadcrumbList",
              itemListElement: [
                {
                  "@type": "ListItem",
                  position: 1,
                  name: "Home",
                  item: baseUrl,
                },
                {
                  "@type": "ListItem",
                  position: 2,
                  name: "Agenda",
                  item: `${baseUrl}/agenda`,
                },
                {
                  "@type": "ListItem",
                  position: 3,
                  name: event.title,
                  item: canonicalUrl,
                },
              ],
            },
          ],
        },
      };
    }
  }

  // 7. Agenda overzicht: /agenda
  if (cleanPath === "/agenda") {
    return {
      title: `Agenda & Inloopavonden | ${partyName}`,
      description: `Bekijk aankomende bijeenkomsten, openbare fractievergaderingen, ideeëncafés en inloopavonden van ${partyLabel} in ${municipality}.`,
      ogTitle: `Agenda van ${partyName} | Kom in gesprek`,
      ogDescription: "Data en locaties van openbare fractievergaderingen, inloopavonden en thema-bijeenkomsten.",
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
      structuredData: {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          {
            "@type": "ListItem",
            position: 1,
            name: "Home",
            item: baseUrl,
          },
          {
            "@type": "ListItem",
            position: 2,
            name: "Agenda",
            item: canonicalUrl,
          },
        ],
      },
    };
  }

  // 8. Fractie / Raadsleden / Bestuur / Steunfractie
  if (cleanPath === "/fractie" || cleanPath === "/raadsleden") {
    const fractieItems =
      activeFractieleden.length > 0
        ? activeFractieleden.map((m: any) => ({
            "@type": "Person",
            name: m.name,
            jobTitle: m.role || m.type || "Gemeenteraadslid",
            worksFor: {
              "@type": "GovernmentOrganization",
              name: `Gemeenteraad ${municipality}`,
            },
            memberOf: {
              "@type": "PoliticalParty",
              name: partyName,
            },
            ...(m.bio ? { description: truncate(stripHtml(m.bio), 200) } : {}),
          }))
        : [];

    return {
      title: `Onze Fractie & Raadsleden | ${partyName}`,
      description: `Maak kennis met onze fractieleden in de gemeenteraad van ${municipality}. Bekijk hun achtergrond, speerpunten en plan direct een belafspraak.`,
      ogTitle: `Fractie & Raadsleden | ${partyLabel}`,
      ogDescription: "Direct aanspreekbare volksvertegenwoordigers met een nuchtere blik en hart voor de inwoners.",
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
      structuredData: {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "ItemList",
            name: `Fractie ${partyName} - Gemeenteraad ${municipality}`,
            itemListElement: fractieItems,
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              {
                "@type": "ListItem",
                position: 1,
                name: "Home",
                item: baseUrl,
              },
              {
                "@type": "ListItem",
                position: 2,
                name: "Fractie",
                item: canonicalUrl,
              },
            ],
          },
        ],
      },
    };
  }

  if (cleanPath === "/bestuur") {
    return {
      title: `Het Partijbestuur | ${partyName}`,
      description: `Het bestuur van ${partyLabel} bewaakt de koers van de vereniging en ondersteunt de fractie in ${municipality}.`,
      ogTitle: `Partijbestuur | ${partyName}`,
      ogDescription: `Informatie over de bestuursleden en de organisatie achter ${partyName}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  if (cleanPath === "/steunfractie") {
    return {
      title: `Steunfractie & Vrijwilligers | ${partyName}`,
      description: `Onze steunfractieleden verdiepen zich in dossiers, bereiden raadsvoorstellen voor en zijn de oren en ogen in de wijken van ${municipality}.`,
      ogTitle: `Steunfractie | ${partyName}`,
      ogDescription: `Meedenken en meedoen met onze lokale beweging in ${municipality}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  // 9. Standpunten & Programma
  if (cleanPath === "/standpunten") {
    const breadcrumbGraph = {
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "Home",
          item: baseUrl,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: "Standpunten",
          item: canonicalUrl,
        },
      ],
    };

    const oslFaq = isOsl
      ? [
          {
            "@type": "FAQPage",
            mainEntity: [
              {
                "@type": "Question",
                name: "Wat is het standpunt van Onafhankelijk Steenwijkerland (OSL) over woningbouw in Steenwijkerland?",
                acceptedAnswer: {
                  "@type": "Answer",
                  text: "Onafhankelijk Steenwijkerland (OSL) pleit voor maximale voorrang voor eigen lokale inwoners en starters op de woningmarkt in Steenwijkerland. Nieuwbouw moet aansluiten op de lokale behoefte met betaalbare koop- en huurwoningen, zonder dat jongeren worden weggepest naar andere gemeenten.",
                },
              },
              {
                "@type": "Question",
                name: "Wat wil Onafhankelijk Steenwijkerland voor de dorpen en kernen in Steenwijkerland?",
                acceptedAnswer: {
                  "@type": "Answer",
                  text: "Onafhankelijk Steenwijkerland staat voor behoud van leefbaarheid en voorzieningen in alle 42 kernen en wijken: dorpshuizen, basisscholen, sportclubs en bereikbaarheid met openbaar vervoer en veilige fietspaden moeten gegarandeerd blijven.",
                },
              },
              {
                "@type": "Question",
                name: "Hoe denkt Onafhankelijk Steenwijkerland over de bescherming van de Weerribben-Wieden?",
                acceptedAnswer: {
                  "@type": "Answer",
                  text: "Nationaal Park Weerribben-Wieden is het unieke visitekaartje van onze gemeente. Wij zetten in op krachtige natuurbescherming in harmonieuze balans met leefbaarheid, agrarische familiebedrijven en respectvolle recreatie.",
                },
              },
              {
                "@type": "Question",
                name: "Wat is de koers rond lokale lasten, OZB en gemeentelijke belastingen?",
                acceptedAnswer: {
                  "@type": "Answer",
                  text: "Onafhankelijk Steenwijkerland streeft naar lage lokale lasten voor inwoners en lokale ondernemers. De gemeente moet eerst kritisch naar haar eigen uitgaven en overhead kijken voordat belastingen zoals de OZB worden verhoogd.",
                },
              },
              {
                "@type": "Question",
                name: "Hoe kunnen inwoners van Steenwijkerland direct contact opnemen met raadsleden?",
                acceptedAnswer: {
                  "@type": "Answer",
                  text: "Via de website van Onafhankelijk Steenwijkerland (OSL) kunnen inwoners direct een persoonlijke belafspraak van 30 minuten inplannen met fractievoorzitter Sammy van Andel of raadslid Lisa Mars op woensdag, donderdag of vrijdag tussen 19:00 en 21:00 uur.",
                },
              },
            ],
          },
        ]
      : [];

    return {
      title: `Standpunten & Verkiezingsprogramma | ${partyLabel}`,
      description: isOsl
        ? "Bekijk de standpunten van Onafhankelijk Steenwijkerland (OSL): voorrang voor eigen inwoners bij woningtoewijzing, behoud van voorzieningen in de dorpen, lage lokale lasten en bescherming van de Weerribben-Wieden."
        : `Bekijk de standpunten en het verkiezingsprogramma van ${partyLabel} voor de gemeente ${municipality}.`,
      ogTitle: `Onze Standpunten | ${partyLabel}`,
      ogDescription: `Duidelijke taal en gezond verstand: ontdek de visie van ${partyName} op ${municipality}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
      structuredData: {
        "@context": "https://schema.org",
        "@graph": [...oslFaq, breadcrumbGraph],
      },
    };
  }

  // 10. Contact
  if (cleanPath === "/contact") {
    return {
      title: `Contact & Belafspraak | ${partyName}`,
      description:
        "Heeft u een vraag of signaal voor de gemeenteraad? Neem contact met ons op of plan een 1-op-1 telefonische afspraak in met een fractielid.",
      ogTitle: `Neem Contact op met ${partyLabel}`,
      ogDescription: "Direct bereikbaar voor inwoners via contactformulier, telefoon of een persoonlijke belafspraak.",
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
      structuredData: {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "ContactPage",
            name: `Contact met ${partyName}`,
            description: `Neem contact op met de raadsfractie van ${partyLabel} in ${municipality}.`,
            url: canonicalUrl,
            mainEntity: {
              "@type": "PoliticalParty",
              name: partyName,
              address: {
                "@type": "PostalAddress",
                streetAddress: isOsl ? "Vendelweg 1" : party.postalAddress || "",
                addressLocality: isOsl ? "Steenwijk" : party.mapCenterName || municipality,
                addressRegion: provinceName,
                ...(isOsl ? { postalCode: "8331 XE" } : {}),
                addressCountry: "NL",
              },
              ...(contactEmail ? { email: contactEmail } : {}),
            },
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              {
                "@type": "ListItem",
                position: 1,
                name: "Home",
                item: baseUrl,
              },
              {
                "@type": "ListItem",
                position: 2,
                name: "Contact",
                item: canonicalUrl,
              },
            ],
          },
        ],
      },
    };
  }

  // 11. Fractielid profiel & bijdragen: /fractie/:id, /raadsleden/:id (en /videos)
  const videoMemberMatch = cleanPath.match(/^\/(?:fractie|raadsleden)\/([a-zA-Z0-9_-]+)(?:\/videos)?$/);
  if (videoMemberMatch && videoMemberMatch[1] !== "videos") {
    const memberId = videoMemberMatch[1].toLowerCase();
    const member = activeFractieleden.find(
      (m: any) =>
        String(m.id).toLowerCase() === memberId ||
        m.name?.toLowerCase().includes(memberId) ||
        (m.slug && m.slug.toLowerCase() === memberId)
    );
    if (member) {
      const memberVideos = (db?.videos || [])
        .filter((v: any) =>
          v.fractieledenIds
            ?.map((fid: any) => String(fid).toLowerCase())
            .includes(String(member.id).toLowerCase())
        )
        .sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime());

      const requestedVideoId = (queryParams.get("v") || queryParams.get("video") || "").toLowerCase();
      const targetVideo = requestedVideoId
        ? memberVideos.find((v: any) => String(v.id).toLowerCase() === requestedVideoId) ||
          (db?.videos || []).find((v: any) => String(v.id).toLowerCase() === requestedVideoId)
        : null;

      if (targetVideo) {
        let rawVTitle = (targetVideo.burgerraadslidTitle || targetVideo.title || "").trim();
        if (rawVTitle) {
          const nameOverRegex = new RegExp(`^${member.name}\\s+over\\s+`, "i");
          rawVTitle = rawVTitle.replace(nameOverRegex, "");
          const tussenkomstRegex = new RegExp(`^tussenkomst(?:\\s+van)?(?:\\s+${member.name})?\\s+over\\s+`, "i");
          rawVTitle = rawVTitle.replace(tussenkomstRegex, "");
          rawVTitle = rawVTitle.replace(
            /^(?:videobijdrage|video bijdrage|videobijdragen|video-bijdrage|bijdrage|inbreng|toelichting)\s*(?:over\s*)?/i,
            ""
          );
          rawVTitle = rawVTitle.replace(/^['"‘“](.*)['"’”]$/, "$1").trim();
        }
        let cleanVTitle = rawVTitle;
        if (
          !cleanVTitle ||
          cleanVTitle.toLowerCase() === "videobijdrage" ||
          cleanVTitle.toLowerCase() === "video bijdrage" ||
          cleanVTitle.toLowerCase() === "bijdrage"
        ) {
          cleanVTitle = "het raadsvoorstel";
        }
        const formattedHeadline = `${member.name} over ‘${cleanVTitle}’`;
        const cleanDesc = targetVideo.description
          ? truncate(stripHtml(targetVideo.description), 160)
          : `Bekijk de toelichting van ${member.name} over ‘${cleanVTitle}’ in de gemeenteraad van ${municipality}.`;

        let videoImage = "";
        if (
          targetVideo.thumbnailUrl &&
          !targetVideo.thumbnailUrl.includes("ytimg") &&
          !targetVideo.thumbnailUrl.includes("hqdefault")
        ) {
          videoImage = resolveImageUrl(baseUrl, targetVideo.thumbnailUrl, partyFallbackOg);
        } else {
          videoImage = `${baseUrl}/api/videos/${targetVideo.id}/thumbnail.jpg`;
        }

        const title = `${formattedHeadline} | ${partyName}`;
        const specificCanonical = `${baseUrl}${cleanPath}?v=${targetVideo.id}`;

        return {
          title,
          description: cleanDesc,
          ogTitle: formattedHeadline,
          ogDescription: cleanDesc,
          ogImage: videoImage,
          ogImageType: videoImage.endsWith(".png") ? "image/png" : "image/jpeg",
          ogImageWidth: 1200,
          ogImageHeight: 630,
          ogImageAlt: formattedHeadline,
          ogType: "video.other",
          canonicalUrl: specificCanonical,
        };
      }

      let selectedImage = "";
      let videoCustomDesc = "";
      if (memberVideos.length > 0) {
        const topVideo = memberVideos[0];
        if (
          topVideo.thumbnailUrl &&
          !topVideo.thumbnailUrl.includes("ytimg") &&
          !topVideo.thumbnailUrl.includes("hqdefault")
        ) {
          selectedImage = resolveImageUrl(baseUrl, topVideo.thumbnailUrl, partyFallbackOg);
        } else {
          selectedImage = `${baseUrl}/api/videos/${topVideo.id}/thumbnail.jpg`;
        }

        if (topVideo.description) {
          videoCustomDesc = truncate(stripHtml(topVideo.description), 160);
        }
      }

      if (!selectedImage) {
        selectedImage = resolveImageUrl(baseUrl, member.imgUrl, partyFallbackOg);
      }

      const isBurger =
        member.type?.toLowerCase() === "burgerraadslid" ||
        member.role?.toLowerCase().includes("burgerraadslid");
      const title = `Video's & Bijdragen van ${member.name} (${
        isBurger ? "Burgerraadslid" : member.role || "Raadslid"
      }) | ${partyName}`;
      const desc =
        videoCustomDesc ||
        `Bekijk alle videobijdragen, raadsdebatten en toelichtingen van ${member.name} in de gemeenteraad van ${municipality}.`;

      return {
        title,
        description: desc,
        ogTitle: title,
        ogDescription: desc,
        ogImage: selectedImage,
        ogImageType: selectedImage.endsWith(".png") ? "image/png" : "image/jpeg",
        ogImageWidth: 1200,
        ogImageHeight: 630,
        ogImageAlt: title,
        ogType: "video.other",
        canonicalUrl,
      };
    }
  }

  // 11b. Directe videoroute: /video/:id of /videos/:id
  const directVideoMatch = cleanPath.match(/^\/videos?\/([a-zA-Z0-9_-]+)$/);
  if (directVideoMatch) {
    const videoId = directVideoMatch[1].toLowerCase();
    const video = (db?.videos || []).find((v: any) => String(v.id).toLowerCase() === videoId);
    if (video) {
      const isExplainer = Boolean(video.isExplainer);
      let speaker: any = null;
      if (!isExplainer) {
        if (video.fractieledenIds && video.fractieledenIds.length > 0) {
          const firstFid = String(video.fractieledenIds[0]).toLowerCase();
          speaker =
            activeFractieleden.find(
              (m: any) =>
                String(m.id).toLowerCase() === firstFid ||
                (m.name && m.name.toLowerCase().includes(firstFid))
            ) || null;
        }
        if (!speaker && video.title) {
          speaker =
            activeFractieleden.find(
              (m: any) => m.name && video.title.toLowerCase().includes(m.name.toLowerCase())
            ) || null;
        }
      }
      const speakerName = speaker?.name || partyName;
      const isBurger =
        speaker?.type?.toLowerCase() === "burgerraadslid" ||
        speaker?.role?.toLowerCase().includes("burgerraadslid");
      const speakerRole = isExplainer
        ? "Explainer"
        : isBurger
          ? "Burgerraadslid"
          : speaker?.role || "Gemeenteraadslid";

      let formattedHeadline = "";
      let cleanVTitle = "";
      if (isExplainer) {
        cleanVTitle = (video.title || "").trim() || "Explainer";
        formattedHeadline = cleanVTitle;
      } else {
        let rawVTitle = (video.burgerraadslidTitle || video.title || "").trim();
        if (rawVTitle) {
          const escapedSpeaker = speakerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const nameOverRegex = new RegExp(`^${escapedSpeaker}\\s+over\\s+`, "i");
          rawVTitle = rawVTitle.replace(nameOverRegex, "");
          const tussenkomstRegex = new RegExp(`^tussenkomst(?:\\s+van)?(?:\\s+${escapedSpeaker})?\\s+over\\s+`, "i");
          rawVTitle = rawVTitle.replace(tussenkomstRegex, "");
          rawVTitle = rawVTitle.replace(
            /^(?:videobijdrage|video bijdrage|videobijdragen|video-bijdrage|bijdrage|inbreng|toelichting)\s*(?:over\s*)?/i,
            ""
          );
          rawVTitle = rawVTitle.replace(/^['"‘“](.*)['"’”]$/, "$1").trim();
        }
        cleanVTitle = rawVTitle;
        if (
          !cleanVTitle ||
          cleanVTitle.toLowerCase() === "videobijdrage" ||
          cleanVTitle.toLowerCase() === "video bijdrage" ||
          cleanVTitle.toLowerCase() === "bijdrage"
        ) {
          cleanVTitle = "het raadsvoorstel";
        }
        formattedHeadline = `${speakerName} over ‘${cleanVTitle}’`;
      }

      const fullContextDesc = stripHtml(video.description || "");
      const cleanDesc = fullContextDesc
        ? truncate(fullContextDesc, 160)
        : isExplainer
          ? `Bekijk deze explainer van ${partyName} over ${cleanVTitle} in ${municipality}.`
          : `Bekijk hoe ${speakerName} spreekt over ‘${cleanVTitle}’ in de gemeenteraad van ${municipality}.`;

      let videoImage = "";
      if (
        video.thumbnailUrl &&
        !video.thumbnailUrl.includes("ytimg") &&
        !video.thumbnailUrl.includes("hqdefault")
      ) {
        videoImage = resolveImageUrl(baseUrl, video.thumbnailUrl, partyFallbackOg);
      } else {
        videoImage = `${baseUrl}/api/videos/${video.id}/thumbnail.jpg`;
      }

      const allWijken = db?.wijken?.length ? db.wijken : isOsl ? BUURTKAART_43_WIJKEN : [];
      const linkedWijk = video.wijkSlug
        ? allWijken.find((w: any) => String(w.slug).toLowerCase() === String(video.wijkSlug).toLowerCase())
        : null;

      const defSp = isOsl ? DEFAULT_VIDEO_STANDPUNTEN[String(video.id)] : undefined;
      const hNr = Number(video.hoofdstukNr ?? defSp?.hoofdstukNr);
      const sNr = Number(video.standpuntNr ?? defSp?.standpuntNr);
      const linkedHoofdstuk = isOsl && hNr ? hoofdstukken.find((h) => h.nr === hNr) : undefined;
      const linkedStandpunt =
        linkedHoofdstuk && sNr ? linkedHoofdstuk.standpunten.find((s) => s.nr === sNr) : undefined;

      const videoCanonicalUrl = `${baseUrl}/video/${video.id}`;
      const uploadDateIso = toIsoDateString(video.date || video.createdAt);
      const embedUrl = extractVideoEmbedUrl(video.videoUrl);
      const isDirectVideoFile =
        video.videoUrl &&
        typeof video.videoUrl === "string" &&
        !embedUrl &&
        /\.(mp4|webm|mov|m4v)(\?|$)/i.test(video.videoUrl);
      const contentUrl = isDirectVideoFile ? resolveImageUrl(baseUrl, video.videoUrl, partyFallbackOg) : undefined;

      const aboutTopics: any[] = [
        { "@type": "Thing", name: cleanVTitle },
        {
          "@type": "AdministrativeArea",
          name: `Gemeente ${municipality}`,
          ...(isOsl ? { sameAs: "https://nl.wikipedia.org/wiki/Steenwijkerland" } : {}),
        },
      ];
      if (video.category) {
        aboutTopics.push({ "@type": "Thing", name: video.category });
      }
      if (linkedWijk) {
        aboutTopics.push({
          "@type": "Place",
          name: `${linkedWijk.naam}, ${municipality}`,
          url: `${baseUrl}/wijken-en-kernen/${linkedWijk.slug}`,
        });
      }
      if (linkedHoofdstuk && linkedStandpunt) {
        aboutTopics.push({
          "@type": "Thing",
          name: `Standpunt H${linkedHoofdstuk.nr}.${linkedStandpunt.nr}: ${linkedStandpunt.titel}`,
          description: linkedStandpunt.standpunt,
          url: `${baseUrl}/standpunten?hoofdstuk=${linkedHoofdstuk.nr}&standpunt=${linkedStandpunt.nr}`,
        });
      }

      const keywordsList = [
        cleanVTitle,
        speakerName,
        partyName,
        partyShort,
        ...(isOsl ? ["voorheen Lijst van Andel"] : []),
        municipality,
        `gemeenteraad ${municipality}`,
        video.category,
        linkedWijk?.naam,
        linkedStandpunt?.titel,
      ].filter(Boolean);

      const breadcrumbItems: any[] = [
        { "@type": "ListItem", position: 1, name: "Home", item: baseUrl },
        { "@type": "ListItem", position: 2, name: "Fractie", item: `${baseUrl}/fractie` },
      ];
      if (speaker) {
        breadcrumbItems.push({
          "@type": "ListItem",
          position: 3,
          name: speaker.name,
          item: `${baseUrl}/raadsleden/${speaker.id}`,
        });
      }
      breadcrumbItems.push({
        "@type": "ListItem",
        position: breadcrumbItems.length + 1,
        name: formattedHeadline,
        item: videoCanonicalUrl,
      });

      const structuredData = {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "VideoObject",
            "@id": `${videoCanonicalUrl}#video`,
            name: formattedHeadline,
            headline: formattedHeadline,
            description: fullContextDesc || cleanDesc,
            abstract: cleanDesc,
            thumbnailUrl: [videoImage],
            uploadDate: uploadDateIso,
            datePublished: uploadDateIso,
            dateModified: toIsoDateString(video.updatedAt || video.date || video.createdAt),
            inLanguage: "nl-NL",
            url: videoCanonicalUrl,
            ...(embedUrl ? { embedUrl } : {}),
            ...(contentUrl ? { contentUrl } : {}),
            author: {
              "@type": "Person",
              name: speakerName,
              jobTitle: speakerRole,
              url: speaker ? `${baseUrl}/raadsleden/${speaker.id}` : `${baseUrl}/fractie`,
              affiliation: {
                "@type": "PoliticalParty",
                "@id": `${baseUrl}/#party`,
                name: partyName,
              },
            },
            creator: {
              "@type": "Person",
              name: speakerName,
              jobTitle: speakerRole,
            },
            publisher: {
              "@type": "PoliticalParty",
              "@id": `${baseUrl}/#party`,
              name: partyName,
              url: baseUrl,
              logo: {
                "@type": "ImageObject",
                url: partyLogoPngUrl,
              },
            },
            contentLocation: {
              "@type": "AdministrativeArea",
              name: linkedWijk ? `${linkedWijk.naam}, ${municipality}` : municipality,
              ...(isOsl ? { sameAs: "https://nl.wikipedia.org/wiki/Steenwijkerland" } : {}),
            },
            about: aboutTopics,
            keywords: keywordsList.join(", "),
            isPartOf: {
              "@type": "WebSite",
              "@id": `${baseUrl}/#website`,
              name: partyLabel,
            },
            mainEntityOfPage: {
              "@type": "WebPage",
              "@id": videoCanonicalUrl,
            },
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: breadcrumbItems,
          },
        ],
      };

      const semanticHtml = `
    <header class="sr-only" style="opacity:0.01;height:1px;overflow:hidden;position:absolute;pointer-events:none;">
      <h1>${escapeHtml(formattedHeadline)}</h1>
      <p>${escapeHtml(cleanDesc)}</p>
    </header>
    <main class="sr-only" style="opacity:0.01;height:1px;overflow:hidden;position:absolute;pointer-events:none;">
      <article>
        <h2>${escapeHtml(formattedHeadline)}</h2>
        <p><strong>Spreker:</strong> ${escapeHtml(speakerName)} (${escapeHtml(speakerRole)}, ${escapeHtml(partyLabel)})</p>
        <p><strong>Onderwerp:</strong> ${escapeHtml(cleanVTitle)}${video.category ? ` • Categorie: ${escapeHtml(video.category)}` : ""}${linkedWijk ? ` • Wijk/Kern: ${escapeHtml(linkedWijk.naam)}` : ""}</p>
        <section>
          <h3>Toelichting &amp; Context</h3>
          <p>${escapeHtml(fullContextDesc || cleanDesc)}</p>
        </section>
        ${
          linkedHoofdstuk && linkedStandpunt
            ? `<section>
          <h3>Gekoppeld Standpunt ${escapeHtml(partyName)} (H${linkedHoofdstuk.nr}.${linkedStandpunt.nr})</h3>
          <p><strong>${escapeHtml(linkedStandpunt.titel)}:</strong> ${escapeHtml(linkedStandpunt.standpunt)}</p>
        </section>`
            : ""
        }
        <nav aria-label="Hoofdmenu">
          <a href="/standpunten">Standpunten</a> |
          <a href="/raadsleden">Raadsleden</a> |
          <a href="/nieuws">Nieuws</a> |
          <a href="/agenda">Agenda</a> |
          <a href="/wijken-en-kernen">Wijken &amp; Kernen</a> |
          <a href="/contact">Contact</a>
        </nav>
      </article>
    </main>`;

      const title = `${formattedHeadline} | ${partyName}`;

      return {
        title,
        description: cleanDesc,
        ogTitle: formattedHeadline,
        ogDescription: cleanDesc,
        ogImage: videoImage,
        ogImageType: videoImage.endsWith(".png") ? "image/png" : "image/jpeg",
        ogImageWidth: 1200,
        ogImageHeight: 630,
        ogImageAlt: formattedHeadline,
        ogType: "video.other",
        canonicalUrl: videoCanonicalUrl,
        author: speakerName,
        publishedTime: uploadDateIso,
        keywords: keywordsList.join(", "),
        structuredData,
        semanticHtml,
      };
    }
  }

  // 11c. Video's overzichtspagina: /videos
  if (cleanPath === "/videos") {
    const allVideos = (db?.videos || [])
      .slice()
      .sort((a: any, b: any) => new Date(b.date).getTime() - new Date(a.date).getTime());
    let ogImage = partyFallbackOg;
    if (allVideos.length > 0) {
      const topVideo = allVideos[0];
      if (
        topVideo.thumbnailUrl &&
        !topVideo.thumbnailUrl.includes("ytimg") &&
        !topVideo.thumbnailUrl.includes("hqdefault")
      ) {
        ogImage = resolveImageUrl(baseUrl, topVideo.thumbnailUrl, partyFallbackOg);
      } else {
        ogImage = `${baseUrl}/api/videos/${topVideo.id}/thumbnail.jpg`;
      }
    }
    return {
      title: `Video's & Debatten | ${partyLabel}`,
      description: `Bekijk alle videobijdragen, raadstoespraken en debatten van de fractie ${partyLabel} in de gemeenteraad van ${municipality}.`,
      ogTitle: `Video's & Debatten - ${partyLabel}`,
      ogDescription: `Bekijk alle videobijdragen, debatten en toespraken van ${partyName} in de gemeenteraad van ${municipality}.`,
      ogImage,
      ogImageType: ogImage.endsWith(".png") ? "image/png" : "image/jpeg",
      ogImageWidth: 1200,
      ogImageHeight: 630,
      ogImageAlt: `Video's & Debatten ${partyName}`,
      ogType: "video.other",
      canonicalUrl: `${baseUrl}/videos`,
    };
  }

  // 12. Doneren & Giftenreglement
  if (cleanPath === "/doneren" || cleanPath === "/doneer" || cleanPath.startsWith("/doneren/")) {
    return {
      title: `Doneren aan ${partyName} | Steun de Lokale Politiek`,
      description: `Steun ${partyLabel} met een vrijwillige gift. Wij zijn een onafhankelijke lokale partij in ${municipality}. Transparantie conform ons Giftenreglement.`,
      ogTitle: `Doneren aan ${partyLabel}`,
      ogDescription: `Help ons op te komen voor de belangen van alle inwoners in ${municipality} met een online donatie.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl: `${baseUrl}/doneren`,
    };
  }

  // 12b. Dossiers / Raadspaneel
  if (cleanPath === "/dossiers" || cleanPath === "/raadspaneel" || cleanPath.startsWith("/dossiers/")) {
    const dossierSlug = cleanPath.startsWith("/dossiers/") ? cleanPath.replace("/dossiers/", "") : "";
    const dossierTitle = dossierSlug
      ? dossierSlug
          .split("-")
          .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ""))
          .join(" ")
      : "Raadsdossiers & Beleidsonderzoek";
    return {
      title: `${dossierTitle} | ${partyName}`,
      description: `Bekijk raadsstukken, documenten en onderzoek binnen het dossier ${dossierTitle} van ${partyLabel}.`,
      ogTitle: `${dossierTitle} | ${partyName}`,
      ogDescription: `Openbare dossiers, onderbouwing en raadsdocumenten voor ${municipality}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  // 12c. Peilingen / Polls
  if (cleanPath === "/peilingen" || cleanPath === "/polls") {
    return {
      title: `Peilingen & Stellingen ${municipality} | ${partyName}`,
      description: `Geef uw mening over actuele onderwerpen en stellingen in de gemeente ${municipality} via de peilingen van ${partyLabel}.`,
      ogTitle: `Peilingen & Stellingen | ${partyName}`,
      ogDescription: `Laat uw stem horen over lokale thema's in ${municipality}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  // 12d. Juridische pagina's
  if (cleanPath === "/privacyverklaring" || cleanPath === "/privacy") {
    return {
      title: `Privacyverklaring (AVG) | ${partyName}`,
      description: `Lees hoe ${partyLabel} zorgvuldig en volgens de AVG omgaat met persoonsgegevens.`,
      ogTitle: `Privacyverklaring | ${partyName}`,
      ogDescription: `Privacyverklaring en gegevensbescherming van ${partyName}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  if (cleanPath === "/algemene-voorwaarden" || cleanPath === "/voorwaarden") {
    return {
      title: `Algemene Voorwaarden | ${partyName}`,
      description: `De algemene voorwaarden voor het gebruik van de website, evenementen en diensten van ${partyName}.`,
      ogTitle: `Algemene Voorwaarden | ${partyName}`,
      ogDescription: `Algemene voorwaarden van ${partyLabel}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  if (cleanPath === "/verwerkingsreglement") {
    return {
      title: `Verwerkingsreglement | ${partyName}`,
      description: `Overzicht van gegevensverwerking en beveiligingsmaatregelen binnen ${partyName}.`,
      ogTitle: `Verwerkingsreglement | ${partyName}`,
      ogDescription: `Verwerkingsreglement en privacywaarborgen van ${partyName}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
    };
  }

  // 13. Login / Register / Reset Password / Dashboard / Admin / SSO / Unsubscribe
  if (
    cleanPath === "/login" ||
    cleanPath === "/registreren" ||
    cleanPath === "/word-lid" ||
    cleanPath === "/wordlid" ||
    cleanPath === "/reset-wachtwoord" ||
    cleanPath === "/dashboard" ||
    cleanPath === "/admin" ||
    cleanPath === "/secretaris" ||
    cleanPath === "/penningmeester" ||
    cleanPath === "/voorzitter" ||
    cleanPath === "/nieuwsbrief/afmelden" ||
    cleanPath === "/authorize" ||
    cleanPath === "/sso/login" ||
    cleanPath === "/sso/logout"
  ) {
    return {
      title:
        cleanPath === "/authorize" || cleanPath === "/sso/login"
          ? `Centrale Login (SSO) | ${partyName}`
          : cleanPath === "/reset-wachtwoord"
          ? `Wachtwoord herstellen | ${partyName}`
          : `Ledenportaal & Beheer | ${partyName}`,
      description: `Inloggen en accountbeheer voor leden en gekoppelde dataproducten van ${partyLabel}.`,
      ogTitle: `Ledenportaal & SSO | ${partyName}`,
      ogDescription: `Centrale authenticatie voor het ledenportaal en gekoppelde dataproducten van ${partyName}.`,
      ogImage: partyFallbackOg,
      ogType: "website",
      canonicalUrl,
      robots: "noindex, nofollow",
    };
  }

  // Default fallback
  return {
    title: defaultTitle,
    description: defaultDesc,
    ogTitle: defaultTitle,
    ogDescription: defaultDesc,
    ogImage: partyFallbackOg,
    ogType: "website",
    canonicalUrl,
  };
}

export function injectMetadataIntoHtml(html: string, meta: PageMetadata): string {
  let modified = html;

  // Title replacement
  if (/<title>.*?<\/title>/i.test(modified)) {
    modified = modified.replace(/<title>.*?<\/title>/i, `<title>${escapeHtml(meta.title)}</title>`);
  } else {
    modified = modified.replace("</head>", `  <title>${escapeHtml(meta.title)}</title>\n</head>`);
  }

  // Helper to replace or inject meta tag (attribute-order independent)
  function setMetaName(name: string, content: string) {
    const escaped = escapeHtml(content);
    const regex = new RegExp(`<meta\\b[^>]*\\bname=["']${name}["'][^>]*>`, "gi");
    if (regex.test(modified)) {
      modified = modified.replace(regex, `<meta name="${name}" content="${escaped}">`);
    } else {
      modified = modified.replace("</head>", `  <meta name="${name}" content="${escaped}">\n</head>`);
    }
  }

  function setMetaProperty(prop: string, content: string) {
    const escaped = escapeHtml(content);
    const regex = new RegExp(`<meta\\b[^>]*\\bproperty=["']${prop}["'][^>]*>`, "gi");
    if (regex.test(modified)) {
      modified = modified.replace(regex, `<meta property="${prop}" content="${escaped}">`);
    } else {
      modified = modified.replace("</head>", `  <meta property="${prop}" content="${escaped}">\n</head>`);
    }
  }

  // Active party branding context
  const activeParty = getEffectivePartySettings();
  const activePartyIsOsl = isDefaultOslParty(activeParty);
  const pwaSig = getPwaBrandSignature(activeParty);
  const activeSiteName = String(activeParty.partyName || "").trim() || "Onafhankelijk Steenwijkerland";
  const activeShortName =
    String(activeParty.partyShortName || "").trim() || (activePartyIsOsl ? "OSL" : activeSiteName);
  const activePartyLabel =
    activeShortName && activeShortName.toLowerCase() !== activeSiteName.toLowerCase()
      ? `${activeSiteName} (${activeShortName})`
      : activeSiteName;
  const activeMunicipality = String(activeParty.municipalityName || "").trim() || "Steenwijkerland";
  const activeThemeColor = /^#[0-9a-fA-F]{6}$/.test(String(activeParty.primaryColor || ""))
    ? activeParty.primaryColor.trim()
    : "#143627";

  // Descriptions
  setMetaName("description", meta.description);
  setMetaProperty("og:description", meta.ogDescription);
  setMetaName("twitter:description", meta.ogDescription);

  // Titles
  setMetaProperty("og:title", meta.ogTitle);
  setMetaName("twitter:title", meta.ogTitle);

  // Author & Geo targeting (overwrite static index.html OSL defaults for non-OSL parties)
  setMetaName("author", meta.author || activeSiteName);
  const geoRegion = getProvinceIsoRegion(activeParty.provinceName, activeParty.provinceProvider);
  const geoLat =
    typeof activeParty.mapCenterLat === "number" && Number.isFinite(activeParty.mapCenterLat)
      ? activeParty.mapCenterLat
      : 52.7889;
  const geoLng =
    typeof activeParty.mapCenterLng === "number" && Number.isFinite(activeParty.mapCenterLng)
      ? activeParty.mapCenterLng
      : 6.1197;
  setMetaName("geo.region", geoRegion);
  setMetaName("geo.placename", activeMunicipality);
  setMetaName("geo.position", `${geoLat};${geoLng}`);
  setMetaName("ICBM", `${geoLat}, ${geoLng}`);

  // Images (Open Graph, WhatsApp, Facebook, iMessage & Twitter)
  const isDefaultOslWebp = meta.ogImage.includes("8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp");
  const effectiveImageType =
    meta.ogImageType ||
    (meta.ogImage.toLowerCase().endsWith(".webp")
      ? "image/webp"
      : meta.ogImage.toLowerCase().endsWith(".png")
      ? "image/png"
      : "image/jpeg");
  const effectiveWidth = meta.ogImageWidth || (isDefaultOslWebp ? 1024 : 1200);
  const effectiveHeight = meta.ogImageHeight || (isDefaultOslWebp ? 1024 : 630);
  const effectiveAlt =
    meta.ogImageAlt || (isDefaultOslWebp ? "Onafhankelijk Steenwijkerland (OSL)" : meta.ogTitle || meta.title);

  setMetaProperty("og:image", meta.ogImage);
  setMetaProperty("og:image:secure_url", meta.ogImage);
  setMetaProperty("og:image:type", effectiveImageType);
  setMetaProperty("og:image:width", String(effectiveWidth));
  setMetaProperty("og:image:height", String(effectiveHeight));
  setMetaProperty("og:image:alt", effectiveAlt);
  setMetaName("twitter:image", meta.ogImage);
  setMetaName("twitter:image:alt", effectiveAlt);

  setMetaProperty("og:type", meta.ogType);
  setMetaProperty("og:url", meta.canonicalUrl);
  setMetaProperty("og:site_name", activeSiteName);
  setMetaName("apple-mobile-web-app-title", activeSiteName);
  setMetaName("theme-color", activeThemeColor);

  // Rewrite manifest & icon links with dynamic version signature so browsers immediately reflect active party logo
  modified = modified.replace(
    /<link\b[^>]*\brel=["']manifest["'][^>]*>/gi,
    `<link rel="manifest" href="/manifest.webmanifest?v=${pwaSig}" />`
  );
  modified = modified.replace(
    /<link\b[^>]*\brel=["']apple-touch-icon["'][^>]*>/gi,
    `<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=${pwaSig}" />`
  );
  modified = modified.replace(
    /<link\b[^>]*\brel=["']icon["'][^>]*\bsizes=["']32x32["'][^>]*>/gi,
    `<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png?v=${pwaSig}" />`
  );
  modified = modified.replace(
    /<link\b[^>]*\brel=["']icon["'][^>]*\bsizes=["']192x192["'][^>]*>/gi,
    `<link rel="icon" type="image/png" sizes="192x192" href="/pwa-192x192.png?v=${pwaSig}" />`
  );
  modified = modified.replace(
    /<link\b[^>]*\brel=["']icon["'][^>]*\btype=["']image\/svg\+xml["'][^>]*>/gi,
    `<link rel="icon" type="image/svg+xml" href="/icon.svg?v=${pwaSig}" />`
  );

  // For non-OSL deployments, remove hardcoded OSL navbar logo preload & OSL Twitter handle
  if (!activePartyIsOsl) {
    modified = modified.replace(
      /<link\b[^>]*\bhref=["']\/assets\/osl-logo-dark-256\.webp[^"']*["'][^>]*>\s*/gi,
      ""
    );
    modified = modified.replace(/<meta\b[^>]*\bname=["']twitter:site["'][^>]*>\s*/gi, "");
  }

  // Twitter Card
  setMetaName("twitter:card", "summary_large_image");

  // Canonical link tag + hreflang alternates
  const safeCanonical = escapeHtml(meta.canonicalUrl);
  const canonicalRegex = /<link\b[^>]*\brel=["']canonical["'][^>]*>/gi;
  if (canonicalRegex.test(modified)) {
    modified = modified.replace(canonicalRegex, `<link rel="canonical" href="${safeCanonical}">`);
  } else {
    modified = modified.replace("</head>", `  <link rel="canonical" href="${safeCanonical}">\n</head>`);
  }

  const hreflangNlRegex = /<link\b[^>]*\bhreflang=["']nl-NL["'][^>]*>/gi;
  if (hreflangNlRegex.test(modified)) {
    modified = modified.replace(hreflangNlRegex, `<link rel="alternate" href="${safeCanonical}" hreflang="nl-NL" />`);
  }
  const hreflangDefaultRegex = /<link\b[^>]*\bhreflang=["']x-default["'][^>]*>/gi;
  if (hreflangDefaultRegex.test(modified)) {
    modified = modified.replace(
      hreflangDefaultRegex,
      `<link rel="alternate" href="${safeCanonical}" hreflang="x-default" />`
    );
  }

  // Optional Robots (e.g. noindex for /admin and /login)
  if (meta.robots) {
    setMetaName("robots", meta.robots);
  }

  // Optional Published / Modified Time for Articles
  if (meta.publishedTime) {
    setMetaProperty("article:published_time", meta.publishedTime);
  }
  if (meta.modifiedTime) {
    setMetaProperty("article:modified_time", meta.modifiedTime);
  }

  // Inject Structured JSON-LD Data if available
  if (meta.structuredData) {
    const jsonLd = JSON.stringify(meta.structuredData);
    const jsonLdScript = `\n  <script type="application/ld+json">\n${jsonLd}\n  </script>\n`;
    modified = modified.replace("</head>", `${jsonLdScript}</head>`);
  }

  // Preload LCP hero image for instant rendering & Core Web Vitals
  if (meta.preloadImage) {
    const isWebp = meta.preloadImage.endsWith(".webp");
    const typeAttr = isWebp ? ' type="image/webp"' : "";
    const preloadImageTag = `  <link rel="preload" as="image" href="${escapeHtml(meta.preloadImage)}"${typeAttr} fetchpriority="high" />\n`;
    modified = modified.replace("</head>", `${preloadImageTag}</head>`);
  }

  // Optional keywords
  if (meta.keywords) {
    setMetaName("keywords", meta.keywords);
  }

  // Pre-render semantic content for LLM crawlers and SEO bots inside <div id="root">
  if (modified.includes('<div id="root"></div>')) {
    const semanticContent =
      meta.semanticHtml ||
      `
    <header class="sr-only" style="opacity:0.01;height:1px;overflow:hidden;position:absolute;pointer-events:none;">
      <h1>${escapeHtml(meta.title)}</h1>
      <p>${escapeHtml(meta.description)}</p>
    </header>
    <main class="sr-only" style="opacity:0.01;height:1px;overflow:hidden;position:absolute;pointer-events:none;">
      <article>
        <h2>${escapeHtml(meta.ogTitle || meta.title)}</h2>
        <p>${escapeHtml(meta.ogDescription || meta.description)}</p>
        <p>Officiële website van politieke partij ${escapeHtml(activePartyLabel)} in ${escapeHtml(activeMunicipality)}.</p>
        <nav aria-label="Hoofdmenu">
          <a href="/standpunten">Standpunten</a> | 
          <a href="/raadsleden">Raadsleden</a> | 
          <a href="/nieuws">Nieuws</a> | 
          <a href="/agenda">Agenda</a> | 
          <a href="/wijken-en-kernen">Wijken &amp; Kernen</a> | 
          <a href="/contact">Contact</a>
        </nav>
      </article>
    </main>`;
    modified = modified.replace('<div id="root"></div>', `<div id="root">${semanticContent}</div>`);
  }

  return modified;
}

function escapeHtml(str?: string | null): string {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
