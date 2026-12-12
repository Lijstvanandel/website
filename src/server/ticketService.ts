import QRCode from "qrcode";
import { getEffectivePartySettings } from "./partySettingsService.js";

function escapeHtml(raw?: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface EventTicket {
  id: string;
  ticketCode: string;
  eventId: string;
  eventTitle: string;
  eventDate: string;
  eventTime?: string;
  userId?: string | null;
  fullName: string;
  email: string;
  phone?: string;
  isMember: boolean;
  registeredAt: string;
  price: number;
  paid: boolean;
  paymentMethod?: string;
  stripeSessionId?: string;
  status: "active" | "cancelled" | "attended";
  cancelledAt?: string;
  cancelReason?: string;
  checkedIn?: boolean;
  checkedInAt?: string;
}

export interface EventCancellation {
  id: string;
  ticketId?: string;
  eventId: string;
  eventTitle: string;
  userId?: string | null;
  fullName: string;
  email: string;
  isMember: boolean;
  registeredAt: string;
  cancelledAt: string;
  hoursBeforeEvent: number;
  hoursAfterRegistration: number;
  reason?: string;
}

/**
 * Bepaalt of de exacte locatie vrijgegeven mag worden:
 * "Locatie wordt pas ter beschikking gesteld na 12 uur na aanmelding van evenement, tenzij het korter dan 12 uur van te voren is."
 */
export function evaluateLocationRelease(
  registeredAt: string,
  eventDate: string,
  eventStartTime?: string,
  locationHiddenUntil12h: boolean = true
): {
  isReleased: boolean;
  isShortNotice: boolean;
  releaseDate: Date;
  hoursUntilEvent: number;
  hoursSinceRegistration: number;
  message: string;
} {
  const regDateObj = new Date(registeredAt);
  const now = new Date();

  // Bereken startmoment van het evenement
  const timeStr = eventStartTime && eventStartTime.trim() ? eventStartTime.trim() : "19:00";
  const [hours, minutes] = timeStr.split(":").map((n) => parseInt(n, 10) || 0);
  const eventStartObj = new Date(eventDate);
  eventStartObj.setHours(hours, minutes, 0, 0);

  // Uren tot evenement start
  const hoursUntilEvent = (eventStartObj.getTime() - now.getTime()) / (1000 * 60 * 60);

  // Uren sinds registratie
  const hoursSinceRegistration = (now.getTime() - regDateObj.getTime()) / (1000 * 60 * 60);

  // Datum waarop 12 uur na aanmelding verstreken is
  const releaseDate = new Date(regDateObj.getTime() + 12 * 60 * 60 * 1000);

  if (!locationHiddenUntil12h) {
    return {
      isReleased: true,
      isShortNotice: false,
      releaseDate,
      hoursUntilEvent,
      hoursSinceRegistration,
      message: "Locatie is openbaar vrijgegeven.",
    };
  }

  // Uitzondering: als het evenement binnen 12 uur plaatsvindt
  if (hoursUntilEvent <= 12) {
    return {
      isReleased: true,
      isShortNotice: true,
      releaseDate,
      hoursUntilEvent,
      hoursSinceRegistration,
      message: "Direct vrijgegeven omdat het evenement binnen 12 uur aanvangt.",
    };
  }

  // Regel: 12 uur na aanmelding
  if (hoursSinceRegistration >= 12) {
    return {
      isReleased: true,
      isShortNotice: false,
      releaseDate,
      hoursUntilEvent,
      hoursSinceRegistration,
      message: "Locatie vrijgegeven (12 uur na aanmelding verstreken).",
    };
  }

  const hoursRemaining = Math.max(0.1, (releaseDate.getTime() - now.getTime()) / (1000 * 60 * 60));
  return {
    isReleased: false,
    isShortNotice: false,
    releaseDate,
    hoursUntilEvent,
    hoursSinceRegistration,
    message: `Locatiebeveiliging actief: Het exacte adres wordt over circa ${Math.ceil(hoursRemaining)} uur vrijgegeven.`,
  };
}

export function extractCityFromAddress(address?: string): string {
  const defaultMunicipality = getEffectivePartySettings().municipalityName || "Gemeente";
  if (!address) return defaultMunicipality;
  const parts = address.split(",").map((p) => p.trim());
  if (parts.length > 1) {
    const lastPart = parts[parts.length - 1];
    const cleaned = lastPart.replace(/^\d{4}\s*[A-Z]{2}\s*/i, "").trim();
    if (cleaned) return cleaned;
  }
  return address;
}

export async function generateTicketQRCodeBuffer(payloadUrl: string): Promise<Buffer> {
  return QRCode.toBuffer(payloadUrl, {
    width: 480,
    margin: 2,
    color: {
      dark: "#000000",
      light: "#ffffff",
    },
    errorCorrectionLevel: "M",
  });
}

export async function generateTicketQRCodeDataUrl(payloadUrl: string): Promise<string> {
  return QRCode.toDataURL(payloadUrl, {
    width: 480,
    margin: 2,
    color: {
      dark: "#000000",
      light: "#ffffff",
    },
    errorCorrectionLevel: "M",
  });
}

function formatDutchDate(d: Date): string {
  try {
    return d.toLocaleDateString("nl-NL", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_e) {
    return d.toISOString();
  }
}

/**
 * Genereert de HTML e-mail voor het ticket, gemodelleerd naar het verstrekte voorbeeld.
 */
export function buildTicketEmailHtml(params: {
  ticket: EventTicket;
  event: any;
  isLocationReleased: boolean;
  releaseDate: Date;
  origin: string;
  qrCodeCidOrDataUrl: string;
  accessToken?: string;
}): string {
  const { ticket, event, isLocationReleased, releaseDate, origin, qrCodeCidOrDataUrl, accessToken } = params;
  const party = getEffectivePartySettings();
  const isOsl =
    party.partyName.toLowerCase().includes("steenwijkerland") ||
    (party.municipalityName || "").toLowerCase().includes("steenwijkerland");
  const partyLabel = party.partyShortName ? `${party.partyName} (${party.partyShortName})` : party.partyName;
  const primaryColor = party.primaryColor || "#143627";
  const accentColor = party.accentColor || "#EAB308";

  let displayDomain = "";
  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.hostname && !["localhost", "127.0.0.1", "0.0.0.0"].includes(parsedOrigin.hostname)) {
      displayDomain = parsedOrigin.hostname;
    }
  } catch {
    // ignore
  }
  if (!displayDomain) {
    const envDomain = (process.env.PRIMARY_DOMAIN || "").trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    if (envDomain && (isOsl || !envDomain.toLowerCase().includes("onafhankelijksteenwijkerland"))) {
      displayDomain = envDomain;
    } else if (party.contactEmail && party.contactEmail.includes("@")) {
      displayDomain = party.contactEmail.split("@")[1].trim();
    } else if (isOsl) {
      displayDomain = "www.onafhankelijksteenwijkerland.nl";
    }
  }
  const contactEmail = (party.contactEmail || (displayDomain ? `info@${displayDomain.replace(/^www\./i, "")}` : "")).trim();

  const tokenQuery = accessToken ? `token=${encodeURIComponent(accessToken)}` : "";
  const ticketUrl = `${origin}/ticket/${ticket.ticketCode}${tokenQuery ? `?${tokenQuery}` : ""}`;
  const cancelUrl = `${origin}/ticket/${ticket.ticketCode}?action=cancel${tokenQuery ? `&${tokenQuery}` : ""}`;

  const resolveAbs = (url?: string) => {
    if (!url || !url.trim()) return "";
    return url.startsWith("http://") || url.startsWith("https://") ? url : `${origin}${url.startsWith("/") ? url : `/${url}`}`;
  };

  const bannerImg = event.thumbnailUrl
    ? resolveAbs(event.thumbnailUrl)
    : party.heroBackgroundUrl
      ? resolveAbs(party.heroBackgroundUrl)
      : isOsl
        ? `${origin}/assets/markt-steenwijk-tbv65eVk.jpg`
        : "";
  const logoImg = resolveAbs(party.logoDarkUrl || party.logoUrl);

  const eventCity = extractCityFromAddress(event.address);

  const locationSection = isLocationReleased
    ? `
      <p style="font-size: 14px; line-height: 140%;">
        <strong>Locatie:</strong><br/>
        ${event.address ? escapeHtml(event.address).replace(/,\s*/g, "<br/>") : escapeHtml(eventCity)}<br/>
        Nederland
      </p>
    `
    : `
      <p style="font-size: 14px; line-height: 140%;">
        <strong>Locatie:</strong><br/>
        Plaats: ${escapeHtml(eventCity)}<br/>
        <span style="display: inline-block; background-color: #fef3c7; color: #92400e; padding: 6px 10px; border-radius: 6px; font-size: 12px; margin-top: 6px; border: 1px solid #fde68a;">
          🔒 <strong>Veiligheidsprotocol:</strong> Het exacte adres wordt op <strong>${formatDutchDate(releaseDate)}</strong> (12 uur na uw aanmelding) automatisch zichtbaar op uw digitale ticket.
        </span>
      </p>
    `;

  const ticketNoteSection = event.ticketNotes
    ? `<p style="font-size: 14px; line-height: 140%;"><strong>Ticket:</strong> ${escapeHtml(event.ticketNotes)}</p>`
    : `<p style="font-size: 14px; line-height: 140%;"><strong>Ticket:</strong> Toegangsbewijs voor bijeenkomst ${escapeHtml(partyLabel)}</p>`;

  const priceNote = ticket.price && ticket.price > 0
    ? `<p style="font-size: 12px; color: #64748b; margin-top: 4px;">Toegangsprijs niet-lid: €${ticket.price.toFixed(2)} (voldaan via iDEAL/kaart, geen cashback bij afmelding)</p>`
    : `<p style="font-size: 12px; color: #16a34a; margin-top: 4px;">Toegang: Gratis ${ticket.isMember ? "(inbegrepen bij lidmaatschap)" : "(openbaar evenement)"}</p>`;

  const footerParts = [escapeHtml(partyLabel)];
  if (contactEmail) footerParts.push(escapeHtml(contactEmail));
  if (displayDomain) footerParts.push(escapeHtml(displayDomain));

  return `<!DOCTYPE HTML PUBLIC "-//W3C//DTD XHTML 1.0 Transitional //EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Ticket: ${escapeHtml(event.title)} #${escapeHtml(ticket.ticketCode)}</title>
  <style type="text/css">
    @media only screen and (min-width: 520px) {
      .u-row { width: 500px !important; }
      .u-row .u-col { vertical-align: top; }
      .u-row .u-col-100 { width: 500px !important; }
    }
    @media (max-width: 520px) {
      .u-row-container { max-width: 100% !important; padding: 0px !important; }
      .u-row .u-col { min-width: 320px !important; max-width: 100% !important; display: block !important; }
      .u-row { width: calc(100% - 20px) !important; }
      .u-col { width: 100% !important; }
    }
    body { margin: 0; padding: 0; font-family: verdana, geneva, sans-serif; background-color: #e7e7e7; color: #000000; }
    table, tr, td { vertical-align: top; border-collapse: collapse; }
    p { margin: 0; margin-bottom: 8px; }
    a { color: ${primaryColor}; text-decoration: underline; }
  </style>
</head>
<body class="clean-body u_body" style="margin: 0; padding: 0; background-color: #e7e7e7; color: #000000">
  <table style="border-collapse: collapse; width: 100%; min-width: 320px; margin: 0 auto; background-color: #e7e7e7;" cellpadding="0" cellspacing="0">
    <tbody>
      <tr>
        <td style="display:none !important; visibility:hidden; font-size:1px; color:#ffffff; line-height:1px; max-height:0px; opacity:0; overflow:hidden;">
          Uw toegangscode voor ${escapeHtml(event.title)} #${escapeHtml(ticket.ticketCode)}
        </td>
      </tr>
      <tr>
        <td style="padding: 20px 10px;" align="center">
          <div class="u-row" style="margin: 0 auto; max-width: 500px; background-color: #ffffff; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 12px rgba(0,0,0,0.08);">
            
            <!-- Hero banner afbeelding of partijheader -->
            <table width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" style="background-color: ${primaryColor}; border-bottom: 3px solid ${accentColor};">
                  ${bannerImg ? `
                  <a href="${ticketUrl}" target="_blank">
                    <img src="${bannerImg}" alt="${escapeHtml(event.title)}" style="width: 100%; max-width: 500px; height: auto; display: block; border: 0;" />
                  </a>
                  ` : `
                  <div style="padding: 22px 20px; text-align: center; color: #ffffff;">
                    ${logoImg ? `<img src="${logoImg}" alt="${escapeHtml(party.partyName)}" style="max-height: 44px; max-width: 180px; width: auto; display: block; margin: 0 auto 10px auto; border: 0;" />` : ""}
                    <div style="font-size: 18px; font-weight: bold; letter-spacing: 0.4px;">${escapeHtml(party.partyName)}</div>
                  </div>
                  `}
                </td>
              </tr>
            </table>

            <!-- Evenement Informatie -->
            <div style="padding: 24px; text-align: left;">
              <p style="font-size: 17px; line-height: 140%; margin-bottom: 12px;">
                <strong>${escapeHtml(event.title)}</strong>
              </p>

              ${ticketNoteSection}
              ${priceNote}

              <p style="font-size: 14px; line-height: 140%; margin-top: 14px;">
                <strong>${escapeHtml(event.date)} &bull; ${escapeHtml(event.startTime || "19:30")} ${event.endTime ? `tot ${escapeHtml(event.endTime)}` : ""}</strong>
              </p>

              <div style="margin: 16px 0; border-top: 1px solid #f1f5f9; padding-top: 14px;">
                ${locationSection}
              </div>

              <!-- Ticket Code & QR Sectie -->
              <div style="margin-top: 20px; padding-top: 16px; border-top: 2px dashed #e2e8f0; text-align: center;">
                <p style="font-size: 15px; line-height: 140%; color: ${primaryColor}; margin-bottom: 14px;">
                  <strong>Uw toegangscode voor het event</strong>
                </p>

                <div style="display: inline-block; padding: 12px; background: #ffffff; border: 2px solid #e2e8f0; border-radius: 12px;">
                  <img src="${qrCodeCidOrDataUrl}" alt="QR Ticket Code #${escapeHtml(ticket.ticketCode)}" width="320" style="max-width: 100%; width: 280px; height: auto; display: block; margin: 0 auto;" />
                  <div style="margin-top: 10px; font-family: monospace; font-size: 16px; font-weight: bold; color: ${primaryColor}; letter-spacing: 2px;">
                    #${escapeHtml(ticket.ticketCode)}
                  </div>
                </div>
                
                <p style="font-size: 12px; color: #64748b; margin-top: 10px;">
                  Toon deze QR-code bij binnenkomst vanaf uw telefoon of print deze e-mail.
                </p>
              </div>

              <!-- Actieknoppen -->
              <div style="margin-top: 24px; padding-top: 18px; border-top: 1px solid #f1f5f9; text-align: center;">
                <a href="${ticketUrl}" style="display: inline-block; background-color: ${primaryColor}; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 9999px; font-weight: bold; font-size: 13px; border: 2px solid ${accentColor};">
                  Bekijk Live Ticket & Exacte Locatie
                </a>

                <div style="margin-top: 16px; font-size: 12px; color: #64748b;">
                  Verhinderd? U kunt zich eenvoudig afmelden via:
                  <br/>
                  <a href="${cancelUrl}" style="color: #ef4444; text-decoration: underline; font-size: 11px;">
                    Meld u hier af voor deze bijeenkomst
                  </a>
                </div>
              </div>
            </div>

            <!-- Footer -->
            <div style="padding: 16px; background-color: ${primaryColor}; border-top: 2px solid ${accentColor}; text-align: center; font-size: 11px; color: #e2e8f0;">
              ${footerParts.join(" &bull; ")}
            </div>

          </div>
        </td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;
}
