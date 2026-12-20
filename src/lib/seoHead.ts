import { isDefaultOslParty, type PublicPartySettings } from "@/context/PartySettingsContext";

const PRIMARY_PUBLIC_ORIGIN = "https://onafhankelijksteenwijkerland.nl";
const DEFAULT_OSL_OG_IMAGE = `${PRIMARY_PUBLIC_ORIGIN}/8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp`;
const DEFAULT_OSL_TITLE = "Onafhankelijk Steenwijkerland (OSL) | Voor alle inwoners";
const DEFAULT_OSL_DESCRIPTION =
  "Onafhankelijk Steenwijkerland (OSL) zet zich in voor nuchtere politiek, betaalbare woningbouw voor inwoners en behoud van dorpen en wijken in Steenwijkerland.";

export interface ClientSeoMeta {
  title?: string;
  description?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  ogImageAlt?: string;
  ogType?: "website" | "article" | "video.other";
  canonicalUrl?: string;
  author?: string;
  publishedTime?: string;
  modifiedTime?: string;
  robots?: string;
}

interface ResolvedSeoParty {
  isOsl: boolean;
  partyName: string;
  partyShortName: string;
  partyLabel: string;
  municipalityName: string;
  slogan: string;
  defaultTitle: string;
  defaultDescription: string;
  defaultOgImage: string;
}

export function resolveSeoPartyContext(party?: Partial<PublicPartySettings> | null): ResolvedSeoParty {
  const isOsl = isDefaultOslParty(party);
  const partyName = String(party?.partyName || "").trim() || "Onafhankelijk Steenwijkerland";
  const partyShortName = String(party?.partyShortName || "").trim() || (isOsl ? "OSL" : partyName);
  const partyLabel =
    partyShortName && partyShortName.toLowerCase() !== partyName.toLowerCase()
      ? `${partyName} (${partyShortName})`
      : partyName;
  const municipalityName = String(party?.municipalityName || "").trim() || "Steenwijkerland";
  const slogan =
    String(party?.slogan || "").trim() ||
    (isOsl ? "Voor alle inwoners" : `Voor alle inwoners van ${municipalityName}`);
  const defaultTitle = isOsl ? DEFAULT_OSL_TITLE : `${partyLabel} | ${slogan}`;
  const defaultDescription = isOsl
    ? DEFAULT_OSL_DESCRIPTION
    : `${partyLabel} zet zich in voor betrokken lokale politiek, leefbare dorpen en wijken en een direct aanspreekbare fractie in ${municipalityName}.`;

  const customMedia =
    String(party?.heroBackgroundUrl || "").trim() ||
    String(party?.logoUrl || "").trim() ||
    String(party?.logoDarkUrl || "").trim();
  const baseOrigin = getPublicCanonicalBaseUrl(party);
  const defaultOgImage = isOsl
    ? DEFAULT_OSL_OG_IMAGE
    : customMedia
    ? customMedia.startsWith("http://") || customMedia.startsWith("https://")
      ? customMedia
      : `${baseOrigin}${customMedia.startsWith("/") ? customMedia : `/${customMedia}`}`
    : `${baseOrigin}/pwa-512x512.png`;

  return {
    isOsl,
    partyName,
    partyShortName,
    partyLabel,
    municipalityName,
    slogan,
    defaultTitle,
    defaultDescription,
    defaultOgImage,
  };
}

export function getPublicCanonicalBaseUrl(party?: Partial<PublicPartySettings> | null): string {
  if (typeof window === "undefined") return PRIMARY_PUBLIC_ORIGIN;
  const host = window.location.hostname.toLowerCase();
  const isOsl = isDefaultOslParty(party);
  if (!isOsl) {
    return window.location.origin;
  }
  const isAliasOrPreview =
    host === "onafhankelijksteenwijkerland.nl" ||
    host === "www.onafhankelijksteenwijkerland.nl" ||
    host.includes("scientiarum.nl") ||
    host.includes("lijstvanandel.nl") ||
    host.includes("localhost") ||
    host.includes("127.0.0.1") ||
    host.includes("run.app") ||
    host.includes("ai-studio.app");
  return isAliasOrPreview ? PRIMARY_PUBLIC_ORIGIN : window.location.origin;
}

export function buildCanonicalUrl(pathname?: string, party?: Partial<PublicPartySettings> | null): string {
  const base = getPublicCanonicalBaseUrl(party);
  const raw = pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  const clean = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
  return `${base}${clean === "/" || clean === "" ? "/" : clean}`;
}

export function resolvePublicOgImage(rawImg?: string, party?: Partial<PublicPartySettings> | null): string {
  const ctx = resolveSeoPartyContext(party);
  if (!rawImg || typeof rawImg !== "string" || !rawImg.trim()) return ctx.defaultOgImage;
  const trimmed = rawImg.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  const cleanPath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${getPublicCanonicalBaseUrl(party)}${cleanPath}`;
}

export function stripHtmlForMeta(raw?: string, maxLen = 160): string {
  if (!raw || typeof raw !== "string") return "";
  const plain = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<head[\s\S]*?<\/head>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLen) return plain;
  const cut = plain.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut) + "...";
}

function upsertMeta(attrName: "name" | "property", attrValue: string, content?: string) {
  if (typeof document === "undefined" || !content) return;
  let el = document.querySelector<HTMLMetaElement>(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertLink(rel: string, href: string, extraAttr?: { key: string; value: string }) {
  if (typeof document === "undefined" || !href) return;
  const selector = extraAttr
    ? `link[rel="${rel}"][${extraAttr.key}="${extraAttr.value}"]`
    : `link[rel="${rel}"]`;
  let el = document.querySelector<HTMLLinkElement>(selector);
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", rel);
    if (extraAttr) el.setAttribute(extraAttr.key, extraAttr.value);
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

export function updateClientSeoHead(meta: ClientSeoMeta, party?: Partial<PublicPartySettings> | null): void {
  if (typeof document === "undefined") return;

  const ctx = resolveSeoPartyContext(party);
  const title = meta.title || ctx.defaultTitle;
  const description = meta.description || ctx.defaultDescription;
  const ogTitle = meta.ogTitle || title;
  const ogDescription = meta.ogDescription || description;
  const canonicalUrl = meta.canonicalUrl || buildCanonicalUrl(undefined, party);
  const ogImage = meta.ogImage ? resolvePublicOgImage(meta.ogImage, party) : ctx.defaultOgImage;
  const ogType = meta.ogType || "website";

  document.title = title;

  upsertLink("canonical", canonicalUrl);
  upsertLink("alternate", canonicalUrl, { key: "hreflang", value: "nl-NL" });
  upsertLink("alternate", canonicalUrl, { key: "hreflang", value: "x-default" });

  upsertMeta("name", "description", description);
  upsertMeta("property", "og:site_name", ctx.partyName);
  upsertMeta("property", "og:type", ogType);
  upsertMeta("property", "og:title", ogTitle);
  upsertMeta("property", "og:description", ogDescription);
  upsertMeta("property", "og:url", canonicalUrl);
  upsertMeta("property", "og:image", ogImage);
  upsertMeta("property", "og:image:secure_url", ogImage);
  const isDefaultOslWebp = ogImage.includes("8842e9c9-2918-4e36-affe-c6a849fb0f0e.webp");
  const imageType = ogImage.toLowerCase().endsWith(".webp")
    ? "image/webp"
    : ogImage.toLowerCase().endsWith(".png")
    ? "image/png"
    : "image/jpeg";
  upsertMeta("property", "og:image:type", imageType);
  if (isDefaultOslWebp) {
    upsertMeta("property", "og:image:width", "1024");
    upsertMeta("property", "og:image:height", "1024");
  }
  upsertMeta("property", "og:image:alt", meta.ogImageAlt || ogTitle);
  upsertMeta("name", "twitter:title", ogTitle);
  upsertMeta("name", "twitter:description", ogDescription);
  upsertMeta("name", "twitter:image", ogImage);
  upsertMeta("name", "twitter:image:alt", meta.ogImageAlt || ogTitle);

  upsertMeta("name", "author", meta.author || ctx.partyName);
  if (meta.publishedTime) upsertMeta("property", "article:published_time", meta.publishedTime);
  if (meta.modifiedTime) upsertMeta("property", "article:modified_time", meta.modifiedTime);
  if (meta.robots) {
    upsertMeta("name", "robots", meta.robots);
  } else {
    upsertMeta("name", "robots", "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1");
  }
}

export function getRouteFallbackSeo(
  pathname: string,
  party?: Partial<PublicPartySettings> | null
): ClientSeoMeta {
  const ctx = resolveSeoPartyContext(party);
  const cleanPath = (pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname).toLowerCase();
  const canonicalUrl = buildCanonicalUrl(cleanPath || "/", party);

  if (cleanPath === "/" || cleanPath === "") {
    return {
      title: ctx.defaultTitle,
      description: ctx.defaultDescription,
      ogTitle: ctx.isOsl
        ? "Onafhankelijk Steenwijkerland (OSL) - Onafhankelijke Lokale Politiek"
        : `${ctx.partyLabel} - Lokale Politiek ${ctx.municipalityName}`,
      ogDescription: ctx.isOsl
        ? "Voorrang voor lokale woningzoekenden, behoud van voorzieningen in onze dorpen en een direct aanspreekbare fractie."
        : ctx.defaultDescription,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/nieuws") {
    return {
      title: `Laatste Nieuws & Persberichten | ${ctx.partyName}`,
      description: ctx.isOsl
        ? "Blijf op de hoogte van moties, raadsvergaderingen, opinie en actueel politiek nieuws uit Steenwijk en alle omliggende kernen."
        : `Blijf op de hoogte van moties, raadsvergaderingen, opinie en actueel politiek nieuws uit ${ctx.municipalityName}.`,
      ogTitle: `Nieuws & Actualiteiten | ${ctx.partyLabel}`,
      ogDescription: `Actueel nieuws over lokale politiek, woningbouw, zorg en voorzieningen in de gemeente ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/agenda") {
    return {
      title: `Agenda & Inloopavonden | ${ctx.partyName}`,
      description: `Bekijk aankomende bijeenkomsten, openbare fractievergaderingen, ideeëncafés en inloopavonden van ${ctx.partyLabel}.`,
      ogTitle: `Agenda van ${ctx.partyName} | Kom in gesprek`,
      ogDescription: "Data en locaties van openbare fractievergaderingen, inloopavonden en thema-bijeenkomsten.",
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/standpunten") {
    return {
      title: `Standpunten & Verkiezingsprogramma | ${ctx.partyLabel}`,
      description: ctx.isOsl
        ? "Bekijk de standpunten van Onafhankelijk Steenwijkerland (OSL): voorrang voor eigen inwoners bij woningtoewijzing, behoud van voorzieningen en lage lokale lasten."
        : `Bekijk de standpunten en het verkiezingsprogramma van ${ctx.partyLabel} voor de gemeente ${ctx.municipalityName}.`,
      ogTitle: `Onze Standpunten | ${ctx.partyLabel}`,
      ogDescription: `Duidelijke taal en gezond verstand: ontdek de visie van ${ctx.partyName} op ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/fractie" || cleanPath === "/raadsleden") {
    return {
      title: `Onze Fractie & Raadsleden | ${ctx.partyName}`,
      description: `Maak kennis met onze fractieleden in de gemeenteraad van ${ctx.municipalityName}. Bekijk hun achtergrond, speerpunten en plan direct een belafspraak.`,
      ogTitle: `Fractie & Raadsleden | ${ctx.partyLabel}`,
      ogDescription: "Direct aanspreekbare volksvertegenwoordigers met een nuchtere blik en hart voor de inwoners.",
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/bestuur") {
    return {
      title: `Het Partijbestuur | ${ctx.partyName}`,
      description: `Het bestuur van ${ctx.partyLabel} bewaakt de koers van de vereniging en ondersteunt de fractie in ${ctx.municipalityName}.`,
      ogTitle: `Partijbestuur | ${ctx.partyName}`,
      ogDescription: `Informatie over de bestuursleden en de organisatie achter ${ctx.partyName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/steunfractie") {
    return {
      title: `Steunfractie & Vrijwilligers | ${ctx.partyName}`,
      description: `Onze steunfractieleden verdiepen zich in dossiers, bereiden raadsvoorstellen voor en zijn de oren en ogen in de wijken van ${ctx.municipalityName}.`,
      ogTitle: `Steunfractie | ${ctx.partyName}`,
      ogDescription: `Meedenken en meedoen met onze lokale beweging in ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/videos") {
    return {
      title: `Video's & Debatten | ${ctx.partyLabel}`,
      description: `Bekijk alle videobijdragen, raadstoespraken en debatten van ${ctx.partyLabel} in de gemeenteraad van ${ctx.municipalityName}.`,
      ogTitle: `Video's & Debatten - ${ctx.partyLabel}`,
      ogDescription: `Bekijk alle videobijdragen, debatten en toespraken van ${ctx.partyName} in de gemeenteraad van ${ctx.municipalityName}.`,
      ogType: "video.other",
      canonicalUrl,
    };
  }
  if (cleanPath === "/wijken-en-kernen" || cleanPath === "/wijken-en/kernen" || cleanPath === "/wijken") {
    return {
      title: `Wijken en Kernen in ${ctx.municipalityName} | ${ctx.partyName}`,
      description: `Ontdek wat ${ctx.partyLabel} doet in jouw dorp, wijk of kern in de gemeente ${ctx.municipalityName}.`,
      ogTitle: `Wijken & Kernen van ${ctx.municipalityName} | ${ctx.partyName}`,
      ogDescription: ctx.isOsl
        ? "Lokale speerpunten en dossiers voor alle 42 kernen en wijken in onze gemeente."
        : `Lokale speerpunten en dossiers voor de wijken en kernen in de gemeente ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/contact") {
    return {
      title: `Contact & Belafspraak | ${ctx.partyName}`,
      description:
        "Heeft u een vraag of signaal voor de gemeenteraad? Neem contact met ons op of plan een 1-op-1 telefonische afspraak in.",
      ogTitle: `Neem Contact op met ${ctx.partyLabel}`,
      ogDescription: "Direct bereikbaar voor inwoners via contactformulier, telefoon of een persoonlijke belafspraak.",
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/doneren" || cleanPath === "/doneer" || cleanPath.startsWith("/doneren/")) {
    return {
      title: `Doneren aan ${ctx.partyName} | Steun de Lokale Politiek`,
      description: `Steun ${ctx.partyLabel} met een vrijwillige gift. Transparantie conform ons Giftenreglement.`,
      ogTitle: `Doneren aan ${ctx.partyLabel}`,
      ogDescription: `Help ons op te komen voor de belangen van alle inwoners in ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/peilingen" || cleanPath === "/polls") {
    return {
      title: `Peilingen & Stellingen | ${ctx.partyName}`,
      description: `Geef uw mening over actuele onderwerpen en stellingen in de gemeente ${ctx.municipalityName}.`,
      ogTitle: `Peilingen & Stellingen | ${ctx.partyName}`,
      ogDescription: `Laat uw stem horen over lokale thema's in ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/dossiers" || cleanPath === "/raadspaneel" || cleanPath.startsWith("/dossiers/")) {
    return {
      title: `Raadsdossiers & Beleidsonderzoek | ${ctx.partyName}`,
      description: `Openbare dossiers, raadsstukken en onderbouwing voor de gemeente ${ctx.municipalityName}.`,
      ogTitle: `Raadsdossiers & Beleidsonderzoek | ${ctx.partyName}`,
      ogDescription: `Openbare dossiers en raadsdocumenten voor ${ctx.municipalityName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/privacyverklaring" || cleanPath === "/privacy") {
    return {
      title: `Privacyverklaring (AVG) | ${ctx.partyName}`,
      description: `Lees hoe ${ctx.partyLabel} zorgvuldig en volgens de AVG omgaat met persoonsgegevens.`,
      ogTitle: `Privacyverklaring | ${ctx.partyName}`,
      ogDescription: `Privacyverklaring en gegevensbescherming van ${ctx.partyName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/algemene-voorwaarden" || cleanPath === "/voorwaarden") {
    return {
      title: `Algemene Voorwaarden | ${ctx.partyName}`,
      description: `De algemene voorwaarden voor het gebruik van de website, evenementen en diensten van ${ctx.partyName}.`,
      ogTitle: `Algemene Voorwaarden | ${ctx.partyName}`,
      ogDescription: `Algemene voorwaarden van ${ctx.partyLabel}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (cleanPath === "/verwerkingsreglement") {
    return {
      title: `Verwerkingsreglement | ${ctx.partyName}`,
      description: `Overzicht van gegevensverwerking en beveiligingsmaatregelen binnen ${ctx.partyName}.`,
      ogTitle: `Verwerkingsreglement | ${ctx.partyName}`,
      ogDescription: `Verwerkingsreglement en privacywaarborgen van ${ctx.partyName}.`,
      ogType: "website",
      canonicalUrl,
    };
  }
  if (
    cleanPath === "/login" ||
    cleanPath === "/register" ||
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
          ? `Centrale Login (SSO) | ${ctx.partyName}`
          : cleanPath === "/reset-wachtwoord"
          ? `Wachtwoord herstellen | ${ctx.partyName}`
          : `Ledenportaal & Beheer | ${ctx.partyName}`,
      description: `Inloggen en accountbeheer voor leden en gekoppelde dataproducten van ${ctx.partyLabel}.`,
      ogType: "website",
      canonicalUrl,
      robots: "noindex, nofollow",
    };
  }

  return {
    title: ctx.defaultTitle,
    description: ctx.defaultDescription,
    canonicalUrl,
  };
}
