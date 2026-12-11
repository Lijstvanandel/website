import path from "path";
import fs from "fs";
import bcrypt from "bcryptjs";
import { BUURTKAART_43_WIJKEN, syncWijkenWithBuurtkaart } from "../data/defaultWijken.js";
import { DEFAULT_FRACTIELEDEN } from "../data/fractieleden.js";
import { DEFAULT_SPEERPUNTEN } from "../data/defaultSpeerpunten.js";
import {
  DEFAULT_LOGIN_BENEFITS,
  DEFAULT_LOGIN_SETTINGS,
} from "../data/loginBenefits.js";
import { LEGAL_DOCUMENTS } from "../data/legalDocuments.js";
import { invalidatePublicSiteSnapshot } from "./siteSnapshotCache.js";
import { getDbFromSqlite, saveDbToSqlite } from "./sqliteDatabase.js";
import { ensureBestuurDocumentPdf } from "./organizationDocService.js";
import {
  getEffectivePartySettings,
  isBlankPartySeedMode,
  type PublicPartySettings,
} from "./partySettingsService.js";
import { buildHoogeveenWijkenRecords } from "./wijkDistributionService.js";

let isInitialDbSeeded = false;

export function buildCleanPartyStarterData(settings: PublicPartySettings) {
  const partyName = settings.partyName || "Lokale Partij";
  const municipalityName = settings.municipalityName || "Uw Gemeente";
  const contactEmail = settings.contactEmail || "info@example.nl";
  const todayIso = new Date().toISOString();
  const todayDate = todayIso.slice(0, 10);

  return {
    fractieleden: [
      {
        id: "starter-raadslid-1",
        name: "Voorbeeld Raadslid",
        role: "Fractievoorzitter",
        type: "Raadslid",
        imgUrl: "",
        bio: `Dit is een startprofiel voor de fractie van ${partyName} in ${municipalityName}. Bewerk of vervang dit profiel in het Beheerdersdashboard en voeg uw eigen fractieleden en foto's toe.`,
        email: contactEmail,
        order: 1,
      },
    ],
    news: [
      {
        id: "welkom-startbericht",
        title: `Welkom op de website van ${partyName}`,
        excerpt: `Volg hier het laatste nieuws, standpunten en ontwikkelingen van ${partyName} voor alle inwoners van ${municipalityName}.`,
        description: `Volg hier het laatste nieuws, standpunten en ontwikkelingen van ${partyName} voor alle inwoners van ${municipalityName}.`,
        content: `<p>Welkom op de officiële website van <strong>${partyName}</strong> in de gemeente <strong>${municipalityName}</strong>.</p><p>Via het Beheerdersdashboard kunt u dit startbericht aanpassen of verwijderen en direct uw eigen nieuwsberichten, foto's, standpunten en agenda-activiteiten publiceren.</p>`,
        date: todayDate,
        createdAt: todayIso,
        author: partyName,
        thumbnailUrl: "",
        headerUrl: "",
        category: "Algemeen",
      },
    ],
    categories: [
      { id: "cat-algemeen", name: "Algemeen", slug: "algemeen" },
      { id: "cat-gemeenteraad", name: "Gemeenteraad", slug: "gemeenteraad" },
      { id: "cat-wijken", name: "Wijken & Dorpen", slug: "wijken-en-dorpen" },
      { id: "cat-persbericht", name: "Persbericht", slug: "persbericht" },
    ],
    membershipSettings: {
      yearlyFee: 25,
      productName: `Lidmaatschap ${partyName} (1 jaar)`,
      bankIban: settings.donationIban || "",
      bankAccountName: settings.donationAccountHolder || partyName,
      contactEmail,
      paymentDescription: `Contributie ${partyName}`,
    },
    chairmanDailyBoard: {
      partyName,
      boardTitle: `Bestuur ${partyName}`,
      boardSubtitle: `Verenigingsbestuur van ${partyName}`,
      pageIntro: `Het bestuur van ${partyName} ondersteunt de vereniging, leden en fractie in de gemeente ${municipalityName}.`,
      chairman: {
        roleTitle: "Voorzitter",
        name: "Nog in te vullen",
        bio: `Bestuursvoorzitter van ${partyName}. Pas deze gegevens aan via het bestuur- of beheerdersportaal.`,
        email: contactEmail,
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
      },
      secretary: {
        roleTitle: "Secretaris",
        name: "Nog in te vullen",
        bio: `Secretaris van ${partyName}.`,
        email: contactEmail,
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
      },
      treasurer: {
        roleTitle: "Penningmeester",
        name: "Nog in te vullen",
        bio: `Penningmeester van ${partyName}.`,
        email: contactEmail,
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
      },
      additionalMembers: [],
      organisatieDocs: [],
    },
    loginBenefits: [
      {
        id: "ben-1",
        icon: "Users",
        text: `Ontmoet betrokken leden en denk rechtstreeks mee over wijken en dorpen in ${municipalityName}.`,
        imageUrl: "",
        imageAlt: `Leden van ${partyName}`,
        order: 1,
      },
      {
        id: "ben-2",
        icon: "FileText",
        text: `Bekijk actuele stukken, agenda's en exclusieve updates van ${partyName} via het ledenportaal.`,
        imageUrl: "",
        imageAlt: `Ledenportaal ${partyName}`,
        order: 2,
      },
      {
        id: "ben-3",
        icon: "Calendar",
        text: `Meld u direct aan voor bijeenkomsten, thema-avonden en ledenvergaderingen in ${municipalityName}.`,
        imageUrl: "",
        imageAlt: `Bijeenkomsten ${municipalityName}`,
        order: 3,
      },
    ],
    loginSettings: {
      sectionTitle: "Voordelen als lid",
      sectionSubtitle: `Als lid van ${partyName} staat u dicht bij de lokale politiek van ${municipalityName} en bouwt u actief mee aan een betrokken gemeenschap.`,
      footerText: `Samen bereiken we meer voor ${municipalityName}.`,
      ctaButtonText: "Sluit u vandaag nog aan",
      autoPlay: true,
      autoPlayIntervalMs: 5000,
    },
  };
}

/**
 * Wipe OSL/Steenwijkerland demo content and initialize a clean starter state for a new/partner party.
 * Preserves user accounts, Vault secrets, party settings, and (optionally) current wijken.
 */
export function resetDatabaseToCleanPartyStarter(
  db: any,
  settings: PublicPartySettings,
  options?: { keepExistingWijken?: boolean }
) {
  const starter = buildCleanPartyStarterData(settings);
  db.partySeededClean = true;
  db.councilResearchSeeded = true;
  db.fractieleden = starter.fractieleden;
  db.news = starter.news;
  db.categories = starter.categories;
  db.videos = [];
  db.podcasts = [];
  db.events = [];
  db.faqs = [];
  db.speerpunten = [];
  db.documents = [];
  db.stemgedrag = [];
  db.stellingen = [];
  db.stellingSubmissions = [];
  db.qrLocations = [];
  db.councilResearchItems = [];
  db.councilAgendaTopics = [];
  db.customDossiers = [];
  db.belafspraken = [];
  db.contactMessages = [];
  db.newsletters = [];
  db.eventTickets = [];
  db.eventCancellations = [];
  db.loginImages = [];
  db.membershipSettings = starter.membershipSettings;
  db.chairmanDailyBoard = starter.chairmanDailyBoard;
  db.loginBenefits = starter.loginBenefits;
  db.loginSettings = starter.loginSettings;
  db.treasurerAccounts = [];
  db.treasurerInvoices = [];
  db.treasurerAfdrachten = [];
  db.treasurerBudget = [];
  db.secretaryMeetings = [];
  db.secretaryActions = [];
  db.chairmanFractieInterviews = [];
  db.chairmanCoffeeChats = [];
  db.chairmanFractieAttendances = [];
  db.chairmanCommittees = [];
  db.chairmanFourYearCycle = [];

  if (!options?.keepExistingWijken) {
    db.wijken = settings.mapPreset === "hoogeveen" ? buildHoogeveenWijkenRecords() : [];
  } else if (!Array.isArray(db.wijken)) {
    db.wijken = settings.mapPreset === "hoogeveen" ? buildHoogeveenWijkenRecords() : [];
  }

  isInitialDbSeeded = true;
  saveDb(db);
  return db;
}

export function getDb() {
  const db = getDbFromSqlite();
  if (isInitialDbSeeded && db && (db.partySeededClean || (Array.isArray(db.fractieleden) && db.fractieleden.length > 0 && Array.isArray(db.wijken) && db.wijken.length > 0))) {
    return db;
  }

  // Clean starter mode for new partner parties (e.g. PARTY_SEED_MODE=blank, Echt Hoogeveen, NotuBiz)
  if (db.partySeededClean || isBlankPartySeedMode()) {
    const settings = getEffectivePartySettings();
    const starter = buildCleanPartyStarterData(settings);
    let mutated = false;

    const ensureArray = (key: string, defaultArr: any[] = []) => {
      if (!Array.isArray(db[key])) {
        db[key] = defaultArr;
        mutated = true;
      }
    };

    ensureArray("users");
    if (!db.partySeededClean) {
      db.partySeededClean = true;
      mutated = true;
    }
    if (!Array.isArray(db.fractieleden) || db.fractieleden.length === 0) {
      db.fractieleden = starter.fractieleden;
      mutated = true;
    }
    if (!Array.isArray(db.news) || db.news.length === 0) {
      db.news = starter.news;
      mutated = true;
    }
    if (!Array.isArray(db.categories) || db.categories.length === 0) {
      db.categories = starter.categories;
      mutated = true;
    }
    if (!Array.isArray(db.wijken)) {
      db.wijken = settings.mapPreset === "hoogeveen" ? buildHoogeveenWijkenRecords() : [];
      mutated = true;
    } else if (db.wijken.length === 0 && settings.mapPreset === "hoogeveen") {
      db.wijken = buildHoogeveenWijkenRecords();
      mutated = true;
    }

    ensureArray("videos");
    ensureArray("podcasts");
    ensureArray("events");
    ensureArray("belafspraken");
    ensureArray("contactMessages");
    ensureArray("newsletterSubscribers");
    ensureArray("newsletters");
    ensureArray("eventTickets");
    ensureArray("eventCancellations");
    ensureArray("councilAgendaTopics");
    ensureArray("customDossiers");
    ensureArray("councilResearchItems");
    ensureArray("faqs");
    ensureArray("documents");
    ensureArray("stemgedrag");
    ensureArray("speerpunten");
    ensureArray("stellingen");
    ensureArray("stellingSubmissions");
    ensureArray("qrLocations");
    ensureArray("loginImages");
    ensureArray("treasurerAccounts");
    ensureArray("treasurerInvoices");
    ensureArray("treasurerAfdrachten");
    ensureArray("treasurerBudget");
    ensureArray("secretaryMeetings");
    ensureArray("secretaryActions");
    ensureArray("chairmanFractieInterviews");
    ensureArray("chairmanCoffeeChats");
    ensureArray("chairmanFractieAttendances");
    ensureArray("chairmanCommittees");
    ensureArray("chairmanFourYearCycle");

    if (!db.councilResearchSeeded) {
      db.councilResearchSeeded = true;
      mutated = true;
    }
    if (!db.membershipSettings) {
      db.membershipSettings = starter.membershipSettings;
      mutated = true;
    }
    if (!db.chairmanDailyBoard) {
      db.chairmanDailyBoard = starter.chairmanDailyBoard;
      mutated = true;
    }
    if (!Array.isArray(db.loginBenefits) || db.loginBenefits.length === 0) {
      db.loginBenefits = starter.loginBenefits;
      mutated = true;
    }
    if (!db.loginSettings || typeof db.loginSettings !== "object") {
      db.loginSettings = starter.loginSettings;
      mutated = true;
    }

    // Ensure primary admin account exists even in clean starter mode when no admin is present yet
    if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "admin" || u.username === "admin")) {
      const isDefaultAdminPass = !process.env.ADMIN_PASSWORD;
      const adminPass = process.env.ADMIN_PASSWORD || "admin123";
      const defaultAdminPass = bcrypt.hashSync(adminPass, 10);
      db.users.push({
        id: "user_admin",
        username: "admin",
        fullName: `Systeembeheerder ${settings.partyName}`,
        email: settings.contactEmail || "info@example.nl",
        role: "admin",
        isActive: true,
        billingStatus: "exempt",
        paidAmount: 0,
        createdAt: new Date().toISOString(),
        password: defaultAdminPass,
        mustChangePassword: isDefaultAdminPass,
        newsletterSubscribed: true,
      });
      mutated = true;
    }

    isInitialDbSeeded = true;
    if (mutated) {
      saveDb(db);
    }
    return db;
  }

  if (!db.users) db.users = [];
  if (!db.fractieleden || db.fractieleden.length === 0) {
    db.fractieleden = JSON.parse(JSON.stringify(DEFAULT_FRACTIELEDEN));
  } else {
    for (const def of DEFAULT_FRACTIELEDEN) {
      if (!db.fractieleden.some((f: any) => String(f.id) === String(def.id) || f.name?.toLowerCase() === def.name.toLowerCase())) {
        db.fractieleden.push({ ...def });
      }
    }
  }
  if (!db.videos) db.videos = [];
  if (!db.podcasts) db.podcasts = [];
  if (!db.belafspraken) db.belafspraken = [];
  if (!db.newsletterSubscribers) db.newsletterSubscribers = [];
  if (!db.newsletters) db.newsletters = [];
  if (!db.eventTickets) db.eventTickets = [];
  if (!db.eventCancellations) db.eventCancellations = [];
  if (!db.councilAgendaTopics) db.councilAgendaTopics = [];
  if (!db.customDossiers) db.customDossiers = [];
  if (!db.councilResearchItems) db.councilResearchItems = [];
  if (!db.councilResearchSeeded && db.councilResearchItems.length === 0) {
    db.councilResearchItems = [
      {
        id: "res-001",
        title: "Rekenkameronderzoek Woningbouw en Vergunningverlening 2025/2026",
        description: "Onderzoek door de Rekenkamer naar de doorlooptijden, efficiency en transparantie van woningbouwvergunningen in de gemeente Steenwijkerland.",
        category: "Ruimtelijke Ordening",
        tags: ["Woningbouw", "Vergunningen", "Rekenkamer"],
        date: "2026-02-15",
        authorName: "Rekenkamer Steenwijkerland",
        createdByName: "Sammy van Andel",
        createdByUsername: "sammy",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Rekenkamer_Woningbouw_Steenwijkerland_2026.pdf",
        fileSize: 1420000,
        comments: [
          {
            id: "cm-001",
            authorUsername: "sammy",
            authorName: "Sammy van Andel",
            note: "Belangrijk rapport om aan te halen bij de komende commissievergadering Ruimte over verkorting van vergunningstermijnen voor starters.",
            createdAt: "2026-02-16T10:30:00.000Z"
          }
        ],
        createdAt: "2026-02-15T09:00:00.000Z"
      },
      {
        id: "res-002",
        title: "Onderzoek Effectiviteit Subsidiebeleid Culturele & Sociale Voorzieningen",
        description: "Evaluatierapport over de maatschappelijke impact van lokale subsidies aan verenigingen, dorpshuizen en cultuurpodia in de kernen.",
        category: "Sociaal Domein",
        tags: ["Subsidies", "Dorpshuizen", "Leefbaarheid"],
        date: "2026-01-20",
        authorName: "Onderzoeksbureau Sociaal Domein",
        createdByName: "Raadslid Fractie OSL",
        createdByUsername: "raadslid",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Evaluatie_Subsidies_Sociaal_Domein_2026.pdf",
        fileSize: 2150000,
        comments: [],
        createdAt: "2026-01-20T14:15:00.000Z"
      },
      {
        id: "res-003",
        title: "Evaluatie Verkeersveiligheid en Fietsinfrastructuur Kernen Steenwijkerland",
        description: "Nulmeting en knelpuntenanalyse van schoolroutes, fietsstraten en rotondes in Steenwijk, Vollenhove en Oldemarkt.",
        category: "Verkeer & Mobiliteit",
        tags: ["Verkeer", "Fietsveiligheid", "Infrastructuur"],
        date: "2025-11-10",
        authorName: "Raadscommissie Ruimte & Mobiliteit",
        createdByName: "Sammy van Andel",
        createdByUsername: "sammy",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Rapport_Verkeersveiligheid_Kernen_2025.pdf",
        fileSize: 3400000,
        comments: [],
        createdAt: "2025-11-10T11:00:00.000Z"
      },
      {
        id: "res-004",
        title: "Gids Competenties & Raadskwaliteit: Debatteren, Amenderen en Instrumenten 2026",
        description: "Praktische handreiking en naslagwerk voor raadsleden om effectiever te agenderen, amenderen en debatteren tijdens raads- en commissievergaderingen.",
        category: "Competenties",
        tags: ["Raadskwaliteit", "Debatteren", "Vaardigheden", "Instrumenten"],
        date: "2026-03-01",
        authorName: "Nederlandse Vereniging voor Raadsleden",
        createdByName: "Sammy van Andel",
        createdByUsername: "sammy",
        fileUrl: "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf",
        fileName: "Gids_Competenties_Raadslidmaatschap_2026.pdf",
        fileSize: 1850000,
        comments: [
          {
            id: "cm-002",
            authorUsername: "sammy",
            authorName: "Sammy van Andel",
            note: "Aanrader voor alle fractieleden om door te nemen met name het hoofdstuk over doeltreffende moties en schriftelijke vragen.",
            createdAt: "2026-03-02T14:20:00.000Z"
          }
        ],
        createdAt: "2026-03-01T08:30:00.000Z"
      }
    ];
    db.councilResearchSeeded = true;
    saveDb(db);
  } else if (!db.councilResearchSeeded) {
    db.councilResearchSeeded = true;
    saveDb(db);
  }
  if (!db.news || !Array.isArray(db.news) || db.news.length === 0) {
    db.news = [
      {
        id: "kopwijzer-rtv-slos",
        title: "Sammy van Andel te gast bij Kopwijzer (RTV SLOS)",
        excerpt: "In de uitzending van Kopwijzer sprak Sammy met de presentator over de speerpunten van Onafhankelijk Steenwijkerland (OSL) en de lokale agenda.",
        description: "In de uitzending van Kopwijzer sprak Sammy met de presentator over de speerpunten van Onafhankelijk Steenwijkerland (OSL) en de lokale agenda.",
        content: "<p>Tijdens de uitzending van Kopwijzer op RTV SLOS ging Sammy van Andel uitgebreid in op de lokale prioriteiten van Onafhankelijk Steenwijkerland (OSL).</p><p>Onderwerpen die voorbijkwamen waren onder meer voorrang voor eigen inwoners op de woningmarkt, het behoud van de Weerribben-Wieden en een bestuurscultuur die dichter bij de inwoner staat. Sammy benadrukte het belang van een lokale, onafhankelijke stem in de raad — vrij van Haagse invloeden.</p>",
        date: "2026-04-18",
        createdAt: "2026-04-18T10:00:00.000Z",
        author: "Redactie",
        thumbnailUrl: "/assets/news-kopwijzer.jpg",
        headerUrl: "/assets/news-kopwijzer.jpg",
        category: "Media"
      },
      {
        id: "nieuwe-impulsen-binnenstad",
        title: "Onafhankelijk Steenwijkerland pleit voor nieuwe impulsen in de binnenstad",
        excerpt: "De fractie dient een motie in om leegstand op de Markt actief aan te pakken en lokale ondernemers ruimte te geven.",
        description: "De fractie dient een motie in om leegstand op de Markt actief aan te pakken en lokale ondernemers ruimte te geven.",
        content: "<p>In de komende raadsvergadering dient Onafhankelijk Steenwijkerland (OSL) een motie in die het college oproept met een concreet plan te komen om leegstand in het centrum van Steenwijk te bestrijden.</p><p>Volgens de fractie verdient de binnenstad een impuls die past bij de identiteit van de gemeente: ruimte voor lokale ondernemers, sfeer op de Markt en een aantrekkelijk verblijfsklimaat voor inwoners én bezoekers.</p>",
        date: "2026-05-02",
        createdAt: "2026-05-02T14:30:00.000Z",
        author: "Onafhankelijk Steenwijkerland",
        thumbnailUrl: "/assets/markt-steenwijk.jpg",
        headerUrl: "/assets/markt-steenwijk.jpg",
        category: "Politiek",
        wijkSlug: "steenwijk-centrum",
        wijkNaam: "Steenwijk Centrum / Binnenstad"
      }
    ];
    saveDb(db);
  }
  if (!db.podcasts || !Array.isArray(db.podcasts) || db.podcasts.length === 0) {
    db.podcasts = [
      {
        id: "pod-1",
        title: "Stem van Steenwijkerland: Wonen, Buitengebied en Voorrang voor Lokale Starters",
        description: "In deze aflevering spreekt fractievoorzitter Sammy van Andel over de wooncrisis in Steenwijkerland, het behoud van dorpsvoorzieningen en waarom lokale starters voorrang verdienen op nieuwbouwwoningen.",
        thumbnailUrl: "/assets/news-kopwijzer.jpg",
        audioUrl: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3",
        category: "Woningbouw & Samenleving",
        wijkSlug: "steenwijk-centrum",
        wijkNaam: "Steenwijk Centrum / Binnenstad",
        duration: "24 min",
        date: "2026-05-01",
        author: "Sammy van Andel",
        authorId: "1",
        spotifyUrl: "https://open.spotify.com",
        appleUrl: "https://podcasts.apple.com",
        views: 184,
        mediaStats: { starts: 184, p25: 142, p50: 118, p75: 95, p100: 76 },
        createdAt: "2026-05-01T10:00:00.000Z"
      },
      {
        id: "pod-2",
        title: "Ondernemen & Dorpskernen: Minder Regels, Meer Ruimte voor de Lokale Markt",
        description: "Een inspirerend gesprek over het versterken van ondernemerschap in Oldemarkt, Vollenhove en Steenwijk. Waarom dorpshuizen en lokale familiebedrijven de ruggengraat van onze gemeente vormen.",
        thumbnailUrl: "/assets/markt-steenwijk.jpg",
        audioUrl: "https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3",
        category: "Lokale Economie",
        wijkSlug: "oldemarkt",
        wijkNaam: "Oldemarkt & Omgeving",
        duration: "19 min",
        date: "2026-04-20",
        author: "Onafhankelijk Steenwijkerland",
        authorId: "",
        spotifyUrl: "https://open.spotify.com",
        appleUrl: "https://podcasts.apple.com",
        views: 129,
        mediaStats: { starts: 129, p25: 98, p50: 82, p75: 64, p100: 49 },
        createdAt: "2026-04-20T14:30:00.000Z"
      }
    ];
    saveDb(db);
  }
  if (!db.events || !Array.isArray(db.events) || db.events.length === 0) {
    db.events = [
      {
        id: "1788383596955",
        title: "Inloopavond en Ideeëncafé Steenwijkerland",
        date: "2026-09-15",
        address: "Markt 1, Steenwijk",
        startTime: "19:30",
        endTime: "21:30",
        shortDescription: "Praat mee over de toekomst van onze gemeente. Iedereen is welkom voor een open gesprek met fractieleden onder het genot van koffie.",
        description: "<p>Onafhankelijk Steenwijkerland (OSL) organiseert een openbare inloopavond in het hart van Steenwijk. Tijdens dit ideeëncafé gaan fractieleden en inwoners met elkaar in gesprek over actuele thema's die spelen in onze wijken en kernen.</p><h3>Wat staat er op de agenda?</h3><ul class=\"list-disc pl-6 my-4 space-y-1\"><li>Woningbouw en voorrang voor lokale inwoners</li><li>Leefbaarheid in de dorpen en bereikbaarheid van voorzieningen</li><li>Ruimte voor vragen, ideeën en directe input voor de gemeenteraad</li></ul><p>Aanmelden is gratis. We zien u graag op dinsdag 15 september op de Markt in Steenwijk!</p>",
        isPublic: true,
        isPublished: true,
        isCancelled: false,
        lat: 52.7901,
        lng: 6.1186,
        thumbnailUrl: "/assets/markt-steenwijk.jpg",
        attendees: [],
        createdAt: "2026-09-02T21:13:16.955Z"
      }
    ];
    saveDb(db);
  } else {
    // Ensure all existing events have shortDescription
    let changed = false;
    db.events.forEach((e: any) => {
      if (!e.shortDescription) {
        e.shortDescription = e.description ? e.description.replace(/<[^>]*>/g, '').substring(0, 160) : "";
        changed = true;
      }
    });
    if (changed) saveDb(db);
  }
  if (!db.categories || !Array.isArray(db.categories) || db.categories.length === 0) {
    db.categories = [
      { id: "cat-1", name: "Politiek", slug: "politiek", description: "Standpunten, moties en raadsdebatten van de fractie", color: "#EAB308" },
      { id: "cat-2", name: "Media", slug: "media", description: "Interviews, artikelen en optredens in de media", color: "#143627" },
      { id: "cat-3", name: "Wijken & Kernen", slug: "wijken-en-kernen", description: "Lokaal nieuws uit de wijken en dorpen in Steenwijkerland", color: "#3d5a80" },
      { id: "cat-4", name: "Woningbouw", slug: "woningbouw", description: "Huisvesting, woningmarkt en nieuwbouw voor inwoners", color: "#d4a373" },
      { id: "cat-5", name: "Evenementen", slug: "evenementen", description: "Inloopavonden, bijeenkomsten en acties", color: "#e76f51" },
      { id: "cat-6", name: "Algemeen", slug: "algemeen", description: "Algemene mededelingen van Onafhankelijk Steenwijkerland", color: "#6c757d" }
    ];
    saveDb(db);
  }
  if (!db.contactMessages || !Array.isArray(db.contactMessages)) {
    db.contactMessages = [
      {
        id: "msg-1",
        name: "Jan Mulder",
        email: "jan.mulder@outlook.com",
        phone: "06-12345678",
        subject: "Vraag over starterslening en nieuwbouw Steenwijkerland",
        message: "Beste fractie van Onafhankelijk Steenwijkerland,\n\nIk las jullie speerpunt over voorrang voor eigen inwoners bij woningbouw. Ik woon al mijn hele leven in Steenwijk en zoek al geruime tijd een betaalbare starterswoning. Hebben jullie plannen om de starterslening in onze gemeente te verruimen of nieuwe projecten te versnellen?\n\nMet vriendelijke groet,\nJan Mulder",
        status: "moet nog beantwoord worden",
        createdAt: "2026-09-01T14:20:00.000Z",
        handledAt: null,
        handledBy: null,
        notes: ""
      },
      {
        id: "msg-2",
        name: "Astrid de Boer",
        email: "astrid.deboer@gmail.com",
        phone: "06-98765432",
        subject: "Snelheid en verkeersveiligheid Oostermeenthe",
        message: "Goedemiddag,\n\nGraag wil ik aandacht vragen voor de verkeerssituatie rondom de basisschool in Oostermeenthe. Er wordt regelmatig te hard gereden tijdens het halen en brengen van de kinderen. Kan de fractie hier aandacht voor vragen in de raad of een verzoek indienen bij het college?\n\nAlvast hartelijk dank,\nAstrid de Boer",
        status: "afgehandeld",
        createdAt: "2026-08-28T09:15:00.000Z",
        handledAt: "2026-08-29T11:00:00.000Z",
        handledBy: "Sammy van Andel",
        notes: "Telefonisch besproken met mw. De Boer. Schriftelijke vragen voorbereid voor wethouder mobiliteit."
      }
    ];
    saveDb(db);
  }
  if (!db.faqs || !Array.isArray(db.faqs) || db.faqs.length === 0) {
    db.faqs = [
      {
        id: "faq-1",
        question: "Wat is de werkwijze van Onafhankelijk Steenwijkerland in Steenwijkerland?",
        answer: "Onafhankelijk Steenwijkerland (OSL) staat voor een nuchtere, transparante en direct benaderbare lokale politiek. Wij geloven in duidelijke taal, gezond verstand en besluitvorming mét de inwoners in plaats van over hen. Wij zijn actief in alle wijken van Steenwijk en de omliggende kernen van Steenwijkerland.",
        category: "Algemeen",
        order: 1,
        published: true,
        createdAt: "2026-08-15T10:00:00.000Z"
      },
      {
        id: "faq-2",
        question: "Hoe kan ik als inwoner een probleem of idee doorgeven aan de fractie?",
        answer: "U kunt ons direct een bericht sturen via het contactformulier op deze pagina, een persoonlijke belafspraak van maximaal 30 minuten inplannen met een van onze raadsleden, of ons mailen via info@onafhankelijksteenwijkerland.nl. Wij reageren doorgaans binnen 1 tot 2 werkdagen en brengen relevante signalen in bij de gemeenteraad of commissievergaderingen.",
        category: "Contact & Inwoners",
        order: 2,
        published: true,
        createdAt: "2026-08-15T10:05:00.000Z"
      },
      {
        id: "faq-3",
        question: "Wat houdt een belafspraak met een fractielid precies in?",
        answer: "Iedere woensdag-, donderdag- en vrijdagavond tussen 19:00 en 21:00 reserveren onze raadsleden tijd voor een-op-een telefonische gesprekken met inwoners. U kiest zelf het gewenste tijdslot via de knop 'Belafspraak inplannen'. Het gesprek duurt maximaal 30 minuten, is vertrouwelijk en vrijblijvend.",
        category: "Contact & Inwoners",
        order: 3,
        published: true,
        createdAt: "2026-08-15T10:10:00.000Z"
      },
      {
        id: "faq-4",
        question: "Wat zijn de belangrijkste speerpunten van Onafhankelijk Steenwijkerland?",
        answer: "Onze kernprioriteiten zijn: voorrang voor eigen inwoners bij woningbouw en toewijzing, behoud en versterking van onze natuur en het veengebied, behoud van voorzieningen en basisscholen in de dorpen en kernen, lagere lokale lasten en een moderne, digitale en efficiënte overheid.",
        category: "Politiek & Standpunten",
        order: 4,
        published: true,
        createdAt: "2026-08-15T10:15:00.000Z"
      },
      {
        id: "faq-5",
        question: "Hoe kan ik lid worden of mij inzetten voor de fractie?",
        answer: "Iedere inwoner van Steenwijkerland die zich herkent in onze visie kan zich aansluiten via de pagina 'Lid worden' of de steunfractie versterken. Als lid ontvangt u uitnodigingen voor onze inloopbijeenkomsten, fractievergaderingen en kunt u meedenken over moties en plannen.",
        category: "Lidmaatschap",
        order: 5,
        published: true,
        createdAt: "2026-08-15T10:20:00.000Z"
      },
      {
        id: "faq-6",
        question: "Hoe kan ik een raadsvergadering bijwonen of inspreken?",
        answer: "De vergaderingen van de gemeenteraad van Steenwijkerland in het gemeentehuis te Steenwijk zijn openbaar. U kunt inspreken tijdens het vragenuur voor inwoners aan het begin van raads- en commissievergaderingen. Neem gerust vooraf contact met ons op als u advies wilt over het inspreekrecht of om uw onderwerp samen voor te bereiden.",
        category: "Politiek & Standpunten",
        order: 6,
        published: true,
        createdAt: "2026-08-15T10:25:00.000Z"
      }
    ];
    saveDb(db);
  }

  const effectiveMapSettings = getEffectivePartySettings();
  if (effectiveMapSettings.mapPreset === "steenwijkerland") {
    // Ensure database is populated and synchronized with the official 42 Buurtkaart units (excluding Groot binnenwater)
    db.wijken = syncWijkenWithBuurtkaart(db.wijken || []);
    saveDb(db);
  } else if (!Array.isArray(db.wijken)) {
    db.wijken = [];
    saveDb(db);
  }

  if (!db.documents || !Array.isArray(db.documents) || db.documents.length === 0) {
    db.documents = [
      {
        id: "doc-concept-programma-2026",
        title: "Concept Partijprogramma 2026-2030",
        description: "Meest recente vertrouwelijke versie ter inzage voor de ALV en fractieberaad met amendementsruimte.",
        category: "Partijprogramma",
        confidentiality: "Vertrouwelijk - Alleen Leden",
        date: "2026-05-10",
        fileUrl: "/uploads/documents/concept_partijprogramma_2026.pdf",
        fileName: "concept_partijprogramma_2026.pdf",
        fileSize: "1.8 MB",
        pageCount: 3,
        author: "Sammy van Andel & Programmacommissie",
        createdAt: "2026-05-10T09:00:00.000Z",
        content: "HOOFDSTUK 1: WONINGBOUW & LEEFBAARHEID IN STEENWIJKERLAND\\n\\n1.1 Voorrang voor lokale woningzoekenden\\nOnafhankelijk Steenwijkerland (OSL) stelt vast dat starters en senioren uit onze eigen kernen en wijken te vaak buiten de boot vallen. In het nieuwe programma eisen wij bindende voorrangsregels voor lokale inwoners bij nieuwbouwprojecten in Steenwijk en omliggende kernen.\\n\\n1.2 Behoud van het unieke landschap\\nBouwen doen we met respect voor het Weerribben-Wieden gebied en ons waardevolle cultuurlandschap. Geen massale hoogbouw in authentieke dorpsgezichten.\\n\\nHOOFDSTUK 2: VOORZIENINGEN & BEREIKBAARHEID\\n\\n2.1 Basisscholen en dorpshuizen\\nIedere kern moet kunnen rekenen op het behoud van ontmoetingsplekken. Het buurthuis is het kloppend hart van de dorpsgemeenschap.\\n\\n2.2 Openbaar vervoer en buurtbussen\\nVerbetering van de aansluiting tussen de buitengebieden en het NS-station in Steenwijk.\\n\\nHOOFDSTUK 3: TRANSPARANTE BESTUURSSTIJL\\n\\nFractieleden zijn direct aanspreekbaar. Besluiten worden genomen in open dialoog met wijkvertegenwoordigers."
      },
      {
        id: "doc-financieel-jaarverslag-2025",
        title: "Financieel Jaarverslag & Begroting 2026",
        description: "Volledige financiële verantwoording van de penningmeester inclusief kascommissieverslag en reserveopbouw.",
        category: "Financiën",
        confidentiality: "Strikt Vertrouwelijk",
        date: "2026-03-28",
        fileUrl: "/uploads/documents/financieel_jaarverslag_2025.pdf",
        fileName: "financieel_jaarverslag_2025.pdf",
        fileSize: "840 KB",
        pageCount: 2,
        author: "Penningmeester Onafhankelijk Steenwijkerland",
        createdAt: "2026-03-28T14:30:00.000Z",
        content: "FINANCIEEL OVERZICHT BOEKJAAR 2025\\n\\n1. BATEN & INKOMSTEN\\n- Contributies geregistreerde leden: € 14.850,-\\n- Vrijwillige donaties & giften: € 6.420,-\\n- Totaal baten: € 21.270,-\\n\\n2. LASTEN & UITGAVEN\\n- Communicatie, website & ledenportaal: € 4.150,-\\n- Zaalhuur ALV & wijkbijeenkomsten: € 2.800,-\\n- Drukwerk & flyers kernenbezoek: € 3.200,-\\n- Reserve campagnekas gemeenteraad 2026: € 9.500,-\\n- Algemene administratie & bankkosten: € 820,-\\n- Totaal lasten: € 20.470,-\\n\\n3. RESULTAAT & BALANS\\nPositief exploitatiesaldo van € 800,- toegevoegd aan de algemene reserve.\\n\\n4. KASCOMMISSIEVERKLARING\\nDe kascommissie heeft de boeken en bankafschriften gecontroleerd en adviseert de ALV om het bestuur decharge te verlenen."
      },
      {
        id: "doc-fractiestatuut-reglement",
        title: "Fractiestatuut & Huishoudelijk Reglement",
        description: "Interne gedragsregels, stemprocedures en vertrouwelijkheidsrichtlijnen van Onafhankelijk Steenwijkerland (OSL).",
        category: "Statuten & Reglementen",
        confidentiality: "Vertrouwelijk - Alleen Leden",
        date: "2026-01-15",
        fileUrl: "/uploads/documents/fractiestatuut_en_reglement.pdf",
        fileName: "fractiestatuut_en_reglement.pdf",
        fileSize: "620 KB",
        pageCount: 2,
        author: "Fractiebestuur",
        createdAt: "2026-01-15T11:00:00.000Z",
        content: "FRACTIESTATUUT ONAFHANKELIJK STEENWIJKERLAND (OSL)\\n\\nARTIKEL 1: GEMEENSCHAPPELIJKE VERANTWOORDELIJKHEID\\n1. De fractie van Onafhankelijk Steenwijkerland vertegenwoordigt de inwoners van Steenwijkerland op basis van het verkiezingsprogramma en lokale speerpunten.\\n2. Leden en fractieleden handelen te allen tijde integer, transparant en met respect voor elkaar.\\n\\nARTIKEL 2: VERTROUWELIJKHEID & DIGITALE STUKKEN\\n1. Documenten aangemerkt als vertrouwelijk zijn uitsluitend bestemd voor geregistreerde leden en fractieleden.\\n2. Het delen, exporteren of kopiëren van interne beraadstukken zonder schriftelijke instemming van de fractievoorzitter is uitdrukkelijk verboden.\\n\\nARTIKEL 3: BESLUITVORMING & STEMPROCEDURE\\n1. Besluiten binnen de fractie worden bij voorkeur genomen op basis van consensus.\\n2. Bij stemming beslist de gewone meerderheid der uitgebrachte geldige stemmen."
      }
    ];
    saveDb(db);
  }

  // Ensure legal documents under "Juridisch & Privacy" exist in db.documents
  if (!db.documents) db.documents = [];
  let legalDocsAdded = false;
  Object.values(LEGAL_DOCUMENTS).forEach((legalDoc) => {
    const exists = (db.documents || []).some(
      (d: any) =>
        d.id === legalDoc.id ||
        (d.title || "").toLowerCase().trim() === legalDoc.title.toLowerCase().trim()
    );
    if (!exists) {
      db.documents.push({
        id: legalDoc.id,
        title: legalDoc.title,
        description: legalDoc.description,
        category: legalDoc.category,
        confidentiality: legalDoc.confidentiality,
        date: legalDoc.date,
        fileUrl: legalDoc.fileUrl,
        fileName: legalDoc.fileName,
        fileSize: legalDoc.fileSize,
        pageCount: legalDoc.pageCount,
        author: legalDoc.author,
        createdAt: new Date().toISOString(),
        content: legalDoc.content,
      });
      legalDocsAdded = true;
    }
  });
  if (legalDocsAdded) {
    saveDb(db);
  }

  if (!db.stemgedrag || !Array.isArray(db.stemgedrag) || db.stemgedrag.length === 0) {
    db.stemgedrag = [
      {
        id: "motie-voorrang-lokale-inwoners",
        title: "Motie: Minimaal 50% voorrang voor lokale woningzoekenden bij nieuwbouw",
        category: "motie",
        motionType: "eigen",
        vote: "voor",
        date: "2026-05-20",
        raadsvergadering: "Raadsvergadering 20 mei 2026",
        resultaat: "Aangenomen",
        description: "Onafhankelijk Steenwijkerland (OSL) heeft deze motie zelf opgesteld en ingediend om bindende afspraken te maken dat minimaal 50% van de nieuwe koop- en huurwoningen in Steenwijkerland met voorrang wordt toegewezen aan inwoners met een aantoonbare economische of maatschappelijke binding met onze gemeente of dorpen. Onze eigen jeugd en gezinnen mogen niet langer verdrongen worden op de woningmarkt.",
        imageUrl: "/assets/markt-steenwijk.jpg",
        pdfUrl: "",
        pdfFileName: "",
        createdAt: "2026-05-20T19:30:00.000Z"
      },
      {
        id: "motie-behoud-dorpshuizen",
        title: "Motie: Structurele subsidiebescherming dorpshuizen en buurthuizen",
        category: "motie",
        motionType: "mede-indiener",
        vote: "voor",
        date: "2026-04-14",
        raadsvergadering: "Raadsvergadering 14 april 2026",
        resultaat: "Aangenomen",
        description: "Als trotse mede-indiener van deze motie staan wij pal voor het behoud van de ontmoetingsplekken in al onze kernen. Het dorpshuis is het kloppend hart van het verenigingsleven. We hebben vóór gestemd omdat bezuinigingen op onze dorpshuizen onacceptabel zijn voor de leefbaarheid en sociale samenhang in het buitengebied.",
        imageUrl: "/assets/t-wiede.jpg",
        pdfUrl: "",
        pdfFileName: "",
        createdAt: "2026-04-14T20:00:00.000Z"
      },
      {
        id: "motie-verhoging-ozb-tarief",
        title: "Raadsvoorstel: Extra verhoging van de Onroerendezaakbelasting (OZB)",
        category: "voorstel",
        motionType: "regulier",
        vote: "tegen",
        date: "2026-03-10",
        raadsvergadering: "Raadsvergadering 10 maart 2026",
        resultaat: "Verworpen",
        description: "Wij hebben resoluut TEGEN dit voorstel gestemd. De woon- en leeflasten voor gezinnen en ondernemers in Steenwijkerland zijn de afgelopen jaren al onevenredig gestegen. De gemeente moet eerst kritisch naar de eigen ambtelijke uitgaven kijken en efficiënter werken voordat de rekening opnieuw bij de hardwerkende inwoner wordt neergelegd.",
        imageUrl: "/assets/stemmen.jpg",
        pdfUrl: "",
        pdfFileName: "",
        createdAt: "2026-03-10T21:15:00.000Z"
      }
    ];
    saveDb(db);
  }

  if (!db.membershipSettings) {
    db.membershipSettings = {
      enabled: true,
      amount: 12.00,
      currency: "eur",
      interval: "year",
      productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
      description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
      requirePaymentAtRegistration: true,
      bankIban: "NL91 RBRB 0823 4192 11",
      bankAccountName: "Onafhankelijk Steenwijkerland",
      manualPaymentAmount: 25.00,
      popupEnabled: true,
      popupDelaySeconds: 90,
      popupTitle: "Lukt het lid worden niet?",
      popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op.",
      updatedAt: new Date().toISOString()
    };
    saveDb(db);
  } else {
    // Ensure fallback fields exist and migrate legacy brand defaults on existing db.membershipSettings
    let modified = false;
    if (db.membershipSettings.productName === "Lidmaatschap Lijst van Andel (1 jaar)") { db.membershipSettings.productName = "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)"; modified = true; }
    if (db.membershipSettings.description === "Jaarlijkse partijcontributie voor leden van Lijst van Andel") { db.membershipSettings.description = "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)"; modified = true; }
    if (db.membershipSettings.bankIban === undefined) { db.membershipSettings.bankIban = "NL91 RBRB 0823 4192 11"; modified = true; }
    if (db.membershipSettings.bankAccountName === undefined || db.membershipSettings.bankAccountName === "Lijst van Andel") { db.membershipSettings.bankAccountName = "Onafhankelijk Steenwijkerland"; modified = true; }
    if (db.membershipSettings.manualPaymentAmount === undefined) { db.membershipSettings.manualPaymentAmount = 25.00; modified = true; }
    if (db.membershipSettings.popupEnabled === undefined) { db.membershipSettings.popupEnabled = true; modified = true; }
    if (db.membershipSettings.popupDelaySeconds === undefined) { db.membershipSettings.popupDelaySeconds = 90; modified = true; }
    if (db.membershipSettings.popupTitle === undefined) { db.membershipSettings.popupTitle = "Lukt het lid worden niet?"; modified = true; }
    if (db.membershipSettings.popupText === undefined) { db.membershipSettings.popupText = "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."; modified = true; }
    if (modified) saveDb(db);
  }

  // Initialize Penningmeester / Treasurer domain data
  if (!db.treasurerAccounts || !Array.isArray(db.treasurerAccounts) || db.treasurerAccounts.length === 0) {
    db.treasurerAccounts = [
      {
        id: "acc_lopend",
        name: "Lopende Rekening (RegioBank)",
        iban: "NL91 RBRB 0823 4192 11",
        type: "lopend",
        balance: 6420.50,
        currency: "EUR",
        description: "Operationele partijrekening: ontvangst contributies, giften en betaling van dagelijkse facturen",
        institution: "RegioBank Steenwijkerland"
      },
      {
        id: "acc_spaar",
        name: "Spaarrekening & Campagnekas 2026",
        iban: "NL14 RBRB 0823 4192 88",
        type: "spaar",
        balance: 14850.00,
        currency: "EUR",
        description: "Bestuursreserve voor onvoorziene uitgaven & opbouw verkiezingskas gemeenteraadsverkiezingen 2026",
        institution: "RegioBank Steenwijkerland"
      },
      {
        id: "acc_fractie",
        name: "Fractierekening (Art. 33 Gemeentewet)",
        iban: "NL72 RBRB 0823 4192 33",
        type: "fractie",
        balance: 4150.00,
        currency: "EUR",
        description: "Gemeentelijke subsidie fractieondersteuning Steenwijkerland (wettelijk gescheiden verantwoording aan gemeenteraad)",
        institution: "RegioBank Steenwijkerland"
      },
      {
        id: "acc_kas",
        name: "Kasgeld / Contant Beheer",
        iban: "-",
        type: "kas",
        balance: 120.00,
        currency: "EUR",
        description: "Beperkte kas voor kleine uitgaven (conform PDF advies Kennispunt: zo min mogelijk contant)",
        institution: "Kluis Partijkantoor Steenwijk"
      }
    ];
    saveDb(db);
  }

  if (!db.treasurerInvoices || !Array.isArray(db.treasurerInvoices) || db.treasurerInvoices.length === 0) {
    db.treasurerInvoices = [
      {
        id: "inv-2026-001",
        invoiceNumber: "FACT-2026-041",
        description: "Zaalhuur ALV & bewonersavond Steenwijk",
        creditor: "Dorpshuis De Burght Steenwijk",
        amount: 350.00,
        date: "2026-09-02",
        category: "Zaalhuur & Bijeenkomsten",
        accountId: "acc_lopend",
        receiptName: "factuur_zaalhuur_burght_sep2026.pdf",
        receiptUrl: "",
        requiresFourEyes: true,
        status: "pending_approval",
        submittedBy: "Hendrik van Dijk (Penningmeester)",
        submittedAt: "2026-09-02T14:30:00.000Z",
        notes: "Spoedige goedkeuring gewenst voor vervaldatum 25 september"
      },
      {
        id: "inv-2026-002",
        invoiceNumber: "DECL-2026-018",
        description: "Drukwerk flyers & campagneposters kernenbezoek",
        creditor: "Drukkerij Steenwijkerland",
        amount: 580.00,
        date: "2026-08-28",
        category: "Campagne & Communicatie",
        accountId: "acc_lopend",
        receiptName: "bon_drukwerk_kernen_2026.pdf",
        receiptUrl: "",
        requiresFourEyes: true,
        status: "approved",
        submittedBy: "Hendrik van Dijk (Penningmeester)",
        approvedBy: "Sammy van Andel (Voorzitter)",
        approvedAt: "2026-08-29T10:15:00.000Z",
        paidAt: "2026-08-30T11:00:00.000Z",
        notes: "Vierogenprincipe akkoord verleend door voorzitter"
      },
      {
        id: "inv-2026-003",
        invoiceNumber: "FACT-2026-039",
        description: "Webhosting, domeinen & Ledenportaal Q3 2026",
        creditor: "Antagonist Hosting BV",
        amount: 145.20,
        date: "2026-08-15",
        category: "ICT & Website",
        accountId: "acc_lopend",
        receiptName: "antagonist_factuur_q3.pdf",
        receiptUrl: "",
        requiresFourEyes: false,
        status: "paid",
        submittedBy: "Hendrik van Dijk (Penningmeester)",
        paidAt: "2026-08-16T09:00:00.000Z",
        notes: "Reguliere kwartaalfactuur ICT"
      },
      {
        id: "inv-2026-004",
        invoiceNumber: "DECL-2026-019",
        description: "Reiskostenvergoeding fractiebezoek Giethoorn & Blokzijl",
        creditor: "Fractieondersteuning Steenwijkerland",
        amount: 78.50,
        date: "2026-09-08",
        category: "Fractieondersteuning",
        accountId: "acc_fractie",
        receiptName: "declaratie_reiskosten_fractie_sep.pdf",
        receiptUrl: "",
        requiresFourEyes: false,
        status: "pending_approval",
        submittedBy: "Lisa Mars (Raadslid)",
        submittedAt: "2026-09-08T16:00:00.000Z",
        notes: "Bezoek aan lokale ondernemers en dorpsbelangen"
      }
    ];
    saveDb(db);
  }

  if (!db.treasurerAfdrachten || !Array.isArray(db.treasurerAfdrachten) || db.treasurerAfdrachten.length === 0) {
    db.treasurerAfdrachten = [
      {
        id: "afd-001",
        politicianName: "Sammy van Andel",
        roleTitle: "Fractievoorzitter / Raadslid",
        mandateTerm: "2022 - 2026",
        percentageOrAmount: "€ 150,- per kwartaal",
        quarterDues: {
          "2026-Q1": { status: "paid", amount: 150, paidAt: "2026-03-12" },
          "2026-Q2": { status: "paid", amount: 150, paidAt: "2026-06-18" },
          "2026-Q3": { status: "paid", amount: 150, paidAt: "2026-09-05" },
          "2026-Q4": { status: "pending", amount: 150, paidAt: null }
        },
        remarks: "Afdracht conform partijreglement Onafhankelijk Steenwijkerland (OSL)"
      },
      {
        id: "afd-002",
        politicianName: "Lisa Mars",
        roleTitle: "Raadslid",
        mandateTerm: "2022 - 2026",
        percentageOrAmount: "€ 100,- per kwartaal",
        quarterDues: {
          "2026-Q1": { status: "paid", amount: 100, paidAt: "2026-03-15" },
          "2026-Q2": { status: "paid", amount: 100, paidAt: "2026-06-20" },
          "2026-Q3": { status: "pending", amount: 100, paidAt: null },
          "2026-Q4": { status: "pending", amount: 100, paidAt: null }
        },
        remarks: "Vergoeding raadslidmaatschap Steenwijkerland"
      }
    ];
    saveDb(db);
  }

  if (!db.treasurerBudget || !Array.isArray(db.treasurerBudget) || db.treasurerBudget.length === 0) {
    db.treasurerBudget = [
      { id: "b-01", type: "income", category: "Ledencontributies", budgeted: 15000, realized: 14850, notes: "Jaarlijkse contributie ledenbestand" },
      { id: "b-02", type: "income", category: "Vrijwillige Giften & Donaties", budgeted: 6500, realized: 6420, notes: "Donaties via website en acties" },
      { id: "b-03", type: "income", category: "Fractievergoeding Art. 33 Gemeentewet", budgeted: 8500, realized: 8500, notes: "Gemeentelijke bijdrage fractieondersteuning" },
      { id: "b-04", type: "income", category: "Afdrachten Politieke Ambtsdragers", budgeted: 1800, realized: 1250, notes: "Kwartaalafdrachten fractieleden" },
      { id: "b-05", type: "expense", category: "Campagne & Communicatie (GR 2026)", budgeted: 12000, realized: 9800, notes: "Drukwerk, posters, advertenties en video's" },
      { id: "b-06", type: "expense", category: "ICT, Website & Ledenportaal", budgeted: 4500, realized: 4150, notes: "Hosting, Meilisearch, softwarelicenties" },
      { id: "b-07", type: "expense", category: "Zaalhuur & Algemene Ledenvergaderingen", budgeted: 3200, realized: 2800, notes: "Locatiekosten ALV en openbare debatten" },
      { id: "b-08", type: "expense", category: "Fractieondersteuning & Onderzoek", budgeted: 5500, realized: 4800, notes: "Vakliteratuur, scholing, advies (art. 33)" },
      { id: "b-09", type: "expense", category: "Algemene Administratie & Bankkosten", budgeted: 1200, realized: 940, notes: "RegioBank kosten, Kamer van Koophandel, WBTR" },
      { id: "b-10", type: "expense", category: "Reservering Verkiezingskas 2026", budgeted: 5400, realized: 5400, notes: "Dotatie aan bestemmingsreserve verkiezingen" }
    ];
    saveDb(db);
  }

  if (!db.treasurerKascommissie) {
    db.treasurerKascommissie = {
      commissieLeden: [
        { name: "Hendrik van Dijk", role: "Voorzitter Kascommissie / Onafhankelijk partijlid", appointedUntil: "ALV 2027" },
        { name: "Marga Jansen-Bakker", role: "Lid Kascommissie / Financieel deskundige", appointedUntil: "ALV 2027" }
      ],
      lastAuditDate: "2026-03-24",
      nextAuditDate: "2027-03-20",
      dechargeStatus: "Goedgekeurd door Kascommissie",
      dechargeAdvice: "De kascommissie heeft de boeken, rekeningafschriften, het kasboek en de onderliggende bewijsstukken (facturen en kwitanties) gecontroleerd. Alle uitgaven boven de drempel voldeden aan het vierogenprincipe. De commissie adviseert de Algemene Ledenvergadering om het bestuur decharge te verlenen voor het gevoerde financiële beheer.",
      reportFileName: "kascommissie_verslag_osl_boekjaar2025.pdf"
    };
    saveDb(db);
  } else if (db.treasurerKascommissie.reportFileName === "kascommissie_verslag_lijstvanandel_boekjaar2025.pdf") {
    db.treasurerKascommissie.reportFileName = "kascommissie_verslag_osl_boekjaar2025.pdf";
    saveDb(db);
  }

  if (!db.treasurerSettings) {
    db.treasurerSettings = {
      fourEyesThreshold: 250,
      wbtrCompliant: true,
      anbiStatusActive: true,
      anbiRsin: "854912034",
      kvkNumber: "08194821",
      bankName: "RegioBank Steenwijkerland",
      lastReviewedAt: new Date().toISOString()
    };
    saveDb(db);
  }

  // Ensure primary admin user account exists for seamless administrator access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "admin" || u.username === "admin")) {
    const isDefaultAdminPass = !process.env.ADMIN_PASSWORD;
    const adminPass = process.env.ADMIN_PASSWORD || "admin123";
    const defaultAdminPass = bcrypt.hashSync(adminPass, 10);
    db.users.push({
      id: "user_admin",
      username: "admin",
      fullName: "Systeembeheerder Onafhankelijk Steenwijkerland",
      email: "info@onafhankelijksteenwijkerland.nl",
      role: "admin",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultAdminPass,
      mustChangePassword: isDefaultAdminPass,
      newsletterSubscribed: true
    });
    saveDb(db);
    if (isDefaultAdminPass) {
      console.warn("\x1b[33m[SECURITY NOTICE] Hoofdbeheerdersaccount 'admin' aangemaakt met standaardwachtwoord. Wijzig dit direct in het beheerderspaneel!\x1b[0m");
    } else {
      console.log("[SECURITY] ✅ Hoofdbeheerdersaccount 'admin' gegarandeerd actief met custom wachtwoord.");
    }
  }

  // Ensure penningmeester user account exists for seamless role access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "penningmeester")) {
    const defaultTreasurerPass = bcrypt.hashSync("penningmeester123", 10);
    db.users.push({
      id: "user_penningmeester",
      username: "penningmeester",
      fullName: "Hendrik van Dijk (Penningmeester)",
      email: "penningmeester@onafhankelijksteenwijkerland.nl",
      role: "penningmeester",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultTreasurerPass,
      mustChangePassword: true,
      newsletterSubscribed: true
    });
    saveDb(db);
  }

  // Ensure secretaris user account exists for seamless role access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "secretaris")) {
    const defaultSecretaryPass = bcrypt.hashSync("secretaris123", 10);
    db.users.push({
      id: "user_secretaris",
      username: "secretaris",
      fullName: "Anja ter Horst (Secretaris)",
      email: "secretaris@onafhankelijksteenwijkerland.nl",
      role: "secretaris",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultSecretaryPass,
      mustChangePassword: true,
      newsletterSubscribed: true
    });
    saveDb(db);
  }

  // Ensure voorzitter user account exists for seamless role access
  if (Array.isArray(db.users) && !db.users.some((u: any) => u.role === "voorzitter")) {
    const defaultChairmanPass = bcrypt.hashSync("voorzitter123", 10);
    db.users.push({
      id: "user_voorzitter",
      username: "voorzitter",
      fullName: "Sammy van Andel (Partijvoorzitter)",
      email: "voorzitter@onafhankelijksteenwijkerland.nl",
      role: "voorzitter",
      isActive: true,
      billingStatus: "exempt",
      paidAmount: 0,
      createdAt: new Date().toISOString(),
      password: defaultChairmanPass,
      mustChangePassword: true,
      newsletterSubscribed: true
    });
    saveDb(db);
  }

  // Initialize Secretaris / Secretariaat domain data (conform Kennispunt Lokale Politieke Partijen)
  if (!db.secretaryMeetings || !Array.isArray(db.secretaryMeetings) || db.secretaryMeetings.length === 0) {
    db.secretaryMeetings = [
      {
        id: "meet-alv-2026-voorjaar",
        title: "Algemene Ledenvergadering (ALV) Voorjaar 2026",
        type: "ALV",
        date: "2026-03-28",
        time: "19:30 - 22:00",
        location: "Dorpshuis De Burght, Steenwijk",
        status: "afgerond",
        agenda: [
          "1. Opening door de voorzitter",
          "2. Vaststelling agenda",
          "3. Notulen vorige ALV najaar 2025",
          "4. Jaarverslag secretaris verenigingsjaar 2025",
          "5. Financieel jaarverslag penningmeester & verslag kascommissie",
          "6. Dechargeverlening bestuur",
          "7. Tussentijdse terugblik fractie & actuele raadsthema's Steenwijkerland",
          "8. Rondvraag en sluiting"
        ],
        minutes: "De vergadering werd om 19:35 geopend door voorzitter Sammy van Andel. Aanwezig: 34 leden. Notulen van de vorige ALV zijn ongewijzigd vastgesteld. Het jaarverslag van secretaris Anja ter Horst werd met applaus ontvangen, waarbij extra waardering werd uitgesproken voor de versterkte communicatie met de dorpskernen. De kascommissie heeft de boeken gecontroleerd en geadviseerd het bestuur decharge te verlenen. De ALV verleent unaniem decharge. Fractieleden lichten actuele dossiers toe. Sluiting om 21:55 uur.",
        decisions: [
          "Notulen ALV najaar 2025 bekrachtigd en vastgesteld",
          "Jaarverslag secretaris 2025 unaniem goedgekeurd",
          "Financieel jaarverslag 2025 goedgekeurd en decharge verleend aan het bestuur",
          "Benoeming mw. E. de Ruiter als nieuw lid van de kascommissie"
        ],
        attachments: ["alv_uitnodiging_voorjaar2026.pdf", "jaarverslag_secretariaat_2025.pdf", "alv_notulen_voorjaar_2026_definitief.pdf"],
        attendeesCount: 34
      },
      {
        id: "meet-bestuur-2026-09",
        title: "Maandelijkse Bestuursvergadering September 2026",
        type: "Bestuursvergadering",
        date: "2026-09-18",
        time: "20:00 - 22:00",
        location: "Fractiekamer / Partijkantoor Steenwijk",
        status: "geagendeerd",
        agenda: [
          "1. Opening & mededelingen dagelijks bestuur (voorzitter, secretaris, penningmeester)",
          "2. Ingekomen post, websiteberichten & belafspraken (overdracht aan fractie)",
          "3. Stand van zaken ledenadministratie en AVG-borging",
          "4. Voortgang actielijst en evaluatie actiepunten",
          "5. Voorbereiding Najaars-ALV & 1-Jaarcyclus (vaststelling jaarplan & begroting 2027)",
          "6. Instellen commissies verkiezingen: programmacommissie & kandidaatstelling",
          "7. Rondvraag en datum volgende vergadering"
        ],
        minutes: "",
        decisions: [],
        attachments: ["agenda_bestuursvergadering_sep2026.pdf", "overzicht_ingekomen_stukken_sep.pdf"],
        attendeesCount: 5
      },
      {
        id: "meet-alv-2026-najaar",
        title: "Algemene Ledenvergadering (ALV) Najaar 2026",
        type: "ALV",
        date: "2026-11-20",
        time: "19:30 - 22:00",
        location: "Zaal De Schans, Giethoorn / Blokzijl",
        status: "voorbereiding",
        agenda: [
          "1. Opening en welkom",
          "2. Vaststelling agenda & notulen ALV voorjaar 2026",
          "3. Presentatie en vaststelling Jaarplan 2027",
          "4. Presentatie en vaststelling Partijbegroting 2027 (penningmeester)",
          "5. Voortgang verkiezingsprogramma & kandidaatstellingsprocedure GR2026/2027",
          "6. Rondvraag en borrel"
        ],
        minutes: "",
        decisions: [],
        attachments: ["concept_agenda_najaarsalv_2026.pdf"],
        attendeesCount: 0
      }
    ];
    saveDb(db);
  }

  if (!db.secretaryActions || !Array.isArray(db.secretaryActions) || db.secretaryActions.length === 0) {
    db.secretaryActions = [
      {
        id: "act-001",
        title: "Notulen ALV voorjaar definitief uitwerken en rondsturen aan alle partijleden",
        meetingTitle: "ALV Voorjaar 2026",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-09-20",
        priority: "hoog",
        status: "voltooid",
        completedAt: "2026-09-04",
        notes: "Notulen digitaal beschikbaar gesteld in het ledenportaal en verzonden per nieuwsbrief."
      },
      {
        id: "act-002",
        title: "Kamer van Koophandel inschrijving actualiseren na bestuursmutaties",
        meetingTitle: "Bestuursvergadering September 2026",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-09-25",
        priority: "hoog",
        status: "in_behandeling",
        notes: "Formulier 17 ingediend via KvK digitaal portaal; wachten op definitief gewaarmerkt uittreksel."
      },
      {
        id: "act-003",
        title: "Jaarlijkse UBO-register herverificatie controleren en bevestigen",
        meetingTitle: "Bestuursvergadering September 2026",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-10-01",
        priority: "normaal",
        status: "open",
        notes: "Wettelijke UBO-verificatie voor alle bevoegde bestuurders (voorzitter, secretaris, penningmeester)."
      },
      {
        id: "act-004",
        title: "Instellen programmacommissie agenderen en vacaturetekst publiceren",
        meetingTitle: "Bestuursvergadering September 2026",
        assignedTo: "Sammy van Andel & Anja ter Horst",
        dueDate: "2026-10-15",
        priority: "hoog",
        status: "open",
        notes: "Oproep voor kandidaten en programmaschrijvers in de komende partijnieuwsbrief en website."
      },
      {
        id: "act-005",
        title: "Privacyverklaring en verwerkersovereenkomsten AVG periodiek auditen",
        meetingTitle: "Regulier Secretariaat",
        assignedTo: "Anja ter Horst (Secretaris)",
        dueDate: "2026-10-30",
        priority: "normaal",
        status: "in_behandeling",
        notes: "Ledenadministratie en webformulieren nalopen op strikte bewaartermijnen en toestemmingsregistratie."
      }
    ];
    saveDb(db);
  }

  if (!db.secretaryCompliance) {
    db.secretaryCompliance = {
      kvk: {
        kvkNumber: "08194821",
        associationName: "Politieke Vereniging Onafhankelijk Steenwijkerland",
        statutorySeat: "Steenwijkerland",
        lastMutationDate: "2026-04-10",
        status: "Actueel en geregistreerd",
        boardMembersRegistered: [
          "Sammy van Andel (Voorzitter)",
          "Anja ter Horst (Secretaris)",
          "Hendrik van Dijk (Penningmeester)"
        ],
        extractAvailable: true
      },
      wbtr: {
        compliant: true,
        tegenstrijdigBelangRegeling: true,
        beletEnOntstentenisRegeling: true,
        meervoudigStemrechtBeperkt: true,
        aansprakelijkheidsverzekeringBestuur: true,
        lastReviewedDate: "2026-08-15",
        notes: "Statuten en bestuursreglement voldoen integraal aan de Wet bestuur en toezicht rechtspersonen (WBTR 2021). Protocol tegenstrijdig belang is formeel vastgelegd."
      },
      ubo: {
        registered: true,
        registrationDate: "2022-03-24",
        lastVerificationDate: "2026-03-10",
        status: "Gevalideerd bij Kamer van Koophandel",
        confirmedUbos: [
          "Sammy van Andel (Voorzitter)",
          "Anja ter Horst (Secretaris)",
          "Hendrik van Dijk (Penningmeester)"
        ]
      },
      avg: {
        compliant: true,
        privacyStatementPublished: true,
        processingRegisterActive: true,
        memberConsentLogged: true,
        dataRetentionPolicyEnforced: true,
        lastAuditDate: "2026-07-01",
        notes: "Ledenadministratie streng beveiligd. Geen onbevoegde doorgifte van persoonsgegevens. Nieuwe leden geven expliciet akkoord conform AVG-richtlijnen."
      },
      giftenreglement: {
        publishedOnWebsite: true,
        adoptedByAlv: true,
        publicationUrl: "/statuten-en-reglementen",
        notes: "Verplicht openbaar giftenreglement voor lokale partijen met gemeenteraadszetel is vastgesteld door de ALV en openbaar gepubliceerd."
      }
    };
    saveDb(db);
  }

  if (!db.secretaryYearcycle || !Array.isArray(db.secretaryYearcycle) || db.secretaryYearcycle.length === 0) {
    db.secretaryYearcycle = [
      {
        quarter: "Q1",
        title: "Voorjaars-ALV, Jaarrekening & Decharge",
        period: "Januari - Maart",
        status: "afgerond",
        items: [
          "Voorbereiden agenda en stukken Voorjaars-ALV",
          "Presentatie Jaarverslag secretaris over verenigingsjaar",
          "Financieel verslag penningmeester & controle door kascommissie",
          "Dechargeverlening aan het bestuur door de ALV",
          "Notulen en besluitenlijst uitwerken en distribueren"
        ]
      },
      {
        quarter: "Q2",
        title: "Themabijeenkomst, Kernenbezoek & Tussentijdse Evaluatie",
        period: "April - Juni",
        status: "afgerond",
        items: [
          "Organiseren themabijeenkomst met leden en inwoners",
          "Tussentijdse evaluatie raadsprogramma met fractieleden",
          "Bijwerken en auditen ledenadministratie (AVG & verhuisberichten)",
          "Bestuursvergaderingen: bewaken voortgang actielijst"
        ]
      },
      {
        quarter: "Q3",
        title: "Start Begrotingscyclus & Verkiezingscommissies",
        period: "Juli - September",
        status: "actief",
        items: [
          "Samen met penningmeester opstellen concept-begroting volgend jaar",
          "Instellen programmacommissie voor verkiezingsprogramma",
          "Scouting en kandidaatstellingscommissie opstarten",
          "Inspectie archiefbeheer en wettelijke compliance (WBTR/KvK/UBO)"
        ]
      },
      {
        quarter: "Q4",
        title: "Najaars-ALV, Jaarplan & Begroting Vaststellen",
        period: "Oktober - December",
        status: "gepland",
        items: [
          "Uitschrijven en organiseren Najaars-ALV",
          "Vaststellen van het partij-jaarplan door de ALV",
          "Vaststellen van de partijbegroting en contributiebedrag",
          "Voortgang verkiezingsprogramma en kandidaatstelling presenteren",
          "Jaarlijkse formaliteiten Kamer van Koophandel afronden"
        ]
      }
    ];
    saveDb(db);
  }

  if (!db.secretaryElections) {
    db.secretaryElections = {
      campaignEvaluation: {
        previousResult: "3 zetels in de gemeenteraad van Steenwijkerland",
        keyLearnings: [
          "Actieve aanwezigheid in de dorpskernen (Blokzijl, Vollenhove, Oldemarkt) leverde een forse stijging in stemmenaantal op.",
          "Digitale peilingen en directe inwonersberichten zorgden voor hoge interactie en betrokkenheid bij jonge gezinnen.",
          "Huis-aan-huis verspreiding van het kernenprogramma versterkte de herkenbaarheid van kandidaten."
        ],
        focusAreasNextElection: "Intensievere zichtbaarheid in het buitengebied, snellere opvolging van bewonerssignalen en vroegtijdige werving van kandidaat-raadsleden."
      },
      programCommittee: {
        status: "In voorbereiding",
        lead: "Dhr. P. de Vries",
        members: ["P. de Vries (voorzitter)", "L. Mars", "A. ter Horst"],
        deadlineDraft: "2026-12-01",
        alvAdoptionDate: "2027-01-20",
        notes: "Schrijfcommissie start in oktober met thematische werksessies."
      },
      candidateCommittee: {
        status: "Scouting & Profielschets",
        lead: "Mw. M. Huisman",
        members: ["M. Huisman", "S. van Andel", "E. van der Berg"],
        interviewPeriod: "November 2026 - Januari 2027",
        kiesraadDeadlinesChecked: true,
        notes: "Profielschets raadsleden en commissieleden vastgesteld door het bestuur."
      }
    };
    saveDb(db);
  }

  // Initialize Voorzitter domain data (conform Kennispunt Lokale Politieke Partijen: 'Voorzitter politieke partij')
  if (!db.chairmanFractieStart) {
    db.chairmanFractieStart = {
      completed: true,
      conductedAt: "2022-04-14",
      lastReviewedAt: "2026-03-20",
      ambitions: "Uitvoering verkiezingsprogramma Steenwijkerland 2022-2026: focus op betaalbare dorpswoningen, leefbaarheid in kernen en Weerribben-Wieden, en een transparant gemeentebestuur.",
      memberInvolvementAgreements: "Periodieke ledenraadplegingen voorafgaand aan zwaarwegende besluitvorming in de raad. Open werkgroepen rond raadsvoorstellen.",
      communicationRules: "Wekelijks informeel overleg tussen fractievoorzitter en partijvoorzitter; fractie opereert als politiek leider in de gemeenteraad, partijbestuur bewaakt partijkaders en statuten.",
      status: "Actueel en periodiek geëvalueerd"
    };
    saveDb(db);
  }

  if (!db.chairmanFractieInterviews || !Array.isArray(db.chairmanFractieInterviews) || db.chairmanFractieInterviews.length === 0) {
    db.chairmanFractieInterviews = [
      {
        id: "int-001",
        politicianName: "Sammy van Andel",
        roleTitle: "Fractievoorzitter / Raadslid",
        interviewDate: "2026-02-18",
        status: "afgerond",
        competencies: "Debatvaardigheden, dossierkennis ruimtelijke ordening, financieel inzicht en coalitieonderhandelingen.",
        supportNeeded: "Intensievere ondersteuning door communicatieteam voor snellere persberichten en fractiestandpunten op sociale media.",
        expectations: "Heldere afstemming over coalitiedynamiek en kaders verkiezingsprogramma; partijbestuur faciliteert zaalruimte en dorpendialogen.",
        notes: "Zeer constructief voortgangsgesprek. Fractievoorzitter ervaart een sterke wisselwerking met het partijbestuur. Permanente scoutingscommissie betrekken bij werving burgerraadsleden.",
        nextReviewDate: "2027-02-15"
      },
      {
        id: "int-002",
        politicianName: "Lisa Mars",
        roleTitle: "Raadslid",
        interviewDate: "2026-03-05",
        status: "afgerond",
        competencies: "Sociaal domein, jeugdzorg, dorpenbeleid (Oldemarkt & Noordelijke kernen) en burgerparticipatie.",
        supportNeeded: "Training onderhandelingsvaardigheden en verdieping in gemeentelijke herindeling en Wmo-regelgeving.",
        expectations: "Duidelijke terugkoppeling vanuit leden over zorgsignalen in de kernen.",
        notes: "Functioneert uitstekend als raadslid. Actieve rol in raadscommissies. Verbinding met inwoners van Oldemarkt en omstreken is een groot pluspunt.",
        nextReviewDate: "2027-03-01"
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanTussenbalans) {
    db.chairmanTussenbalans = {
      completedDate: "2024-05-20",
      term: "Halverwege raadsperiode (2-jaars tussenbalans)",
      programRealizationScore: 82,
      summary: "Evaluatie na twee jaar raadsperiode: 82% van de speerpunten uit het verkiezingsprogramma is ingebracht via moties of amendementen in de gemeenteraad van Steenwijkerland.",
      cooperationAssessment: "De fractie opereert hecht en zichtbaar. Samenwerking met het partijbestuur verloopt soepel met duidelijke rolscheiding tussen politiek leider en partijorganisatie.",
      inhabitantCommunication: "De belafspraken en spreekuren in dorpshuizen worden goed bezocht. Aandachtspunt blijft snellere reactietijd op ingekomen websitevragen.",
      actionPoints: [
        "Organiseren van twee thematische dorpendialogen in Giethoorn en Vollenhove",
        "Permanente scoutingscommissie activeren voor kandidaatstelling volgende verkiezingen",
        "Opleidingsbudget fractie verhogen voor mediatraining"
      ],
      status: "Vastgesteld en gedeeld met partijbestuur"
    };
    saveDb(db);
  }

  if (!db.chairmanCoffeeChats || !Array.isArray(db.chairmanCoffeeChats) || db.chairmanCoffeeChats.length === 0) {
    db.chairmanCoffeeChats = [
      {
        id: "cof-001",
        date: "2026-09-10",
        location: "Café De Rechter / Fractiekamer Steenwijk",
        topics: "Rolbewaking: onderscheid partijvereniging vs. fractieleiding in de raad. Vooruitblik campagne 4-jaarcyclus.",
        conclusions: "Uitstekende verstandhouding. Fractievoorzitter schuift aan bij de Najaars-ALV om politieke highlights toe te lichten.",
        actionAgreed: "Secretariaat levert ledenlijst aan voor uitnodigingen dorpenbezoek."
      },
      {
        id: "cof-002",
        date: "2026-08-20",
        location: "Dorpshuis Oldemarkt",
        topics: "Afstemming over kandidatenlijst en permanente scoutingscommissie.",
        conclusions: "Scoutingscommissie krijgt mandaat van het bestuur om gesprekken te starten met potentiële kandidaten.",
        actionAgreed: "Voorzitter bespreekt profielschets in bestuursvergadering september."
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanFractieAttendances || !Array.isArray(db.chairmanFractieAttendances) || db.chairmanFractieAttendances.length === 0) {
    db.chairmanFractieAttendances = [
      {
        id: "att-001",
        date: "2026-09-08",
        attendee: "Sammy van Andel (Partijvoorzitter)",
        keyTopics: "Voorbereiding raadsvergadering Steenwijkerland over woningbouwlocaties en dorpsvisie Blokzijl.",
        alignmentNotes: "Bestuur heeft aandacht gevraagd voor de afgesproken partijbeginselen omtrent groenbehoud en inspraak omwonenden.",
        nextDate: "2026-09-22"
      },
      {
        id: "att-002",
        date: "2026-06-16",
        attendee: "Sammy van Andel (Partijvoorzitter)",
        keyTopics: "Kadernota 2027 en gemeentelijke begrotingsscenario's.",
        alignmentNotes: "Afgestemd met penningmeester over financiële impact en fractievergoeding art. 33 Gemeentewet.",
        nextDate: "2026-09-08"
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanCommittees || !Array.isArray(db.chairmanCommittees) || db.chairmanCommittees.length === 0) {
    db.chairmanCommittees = [
      {
        id: "com-scouting",
        name: "Permanente Scoutingscommissie",
        purpose: "Continu zoeken naar nieuw politiek talent, kandidaat-raadsleden, commissieleden en bestuursopvolging in Steenwijkerland.",
        lead: "Hendrik van Dijk",
        members: ["Hendrik van Dijk", "Lisa Mars", "Onafhankelijk partijlid"],
        status: "actief",
        mandate: "Jaarlijkse talentgesprekken en voorbereiding voordracht kandidatenlijst aan de ALV",
        progressNotes: "3 potentiële kandidaat-raadsleden in kaart gebracht voor komende gemeenteraadsverkiezingen."
      },
      {
        id: "com-comm",
        name: "Communicatieteam & Woordvoering",
        purpose: "Website op orde houden, regelmatige sociale media publicaties, persberichten verzorgen en perswoordvoering.",
        lead: "Anja ter Horst (Secretariaat)",
        members: ["Anja ter Horst", "Stef Mars", "Webmaster"],
        status: "actief",
        mandate: "Perscontact en wekelijkse social media uitingen",
        progressNotes: "Ledenportaal gelanceerd; bereik op sociale media in Steenwijkerland met 35% gestegen."
      },
      {
        id: "com-ledenwerving",
        name: "Ledenwerving & Betrokkenheid",
        purpose: "Ledenwervingscampagnes organiseren in de kernen van Steenwijkerland en binding met actieve leden versterken.",
        lead: "Peter van Leeuwen",
        members: ["Peter van Leeuwen", "Vrijwilligerscoördinator"],
        status: "actief",
        mandate: "Actieve stands op jaarmarkten, welkomstpakket nieuwe leden",
        progressNotes: "14 nieuwe leden ingeschreven in 2026; welkomstgesprekken worden binnen 2 weken gevoerd."
      },
      {
        id: "com-programma",
        name: "Verkiezingsprogrammacommissie",
        purpose: "Het opstellen en actualiseren van het verkiezingsprogramma ter vaststelling door de Algemene Ledenvergadering.",
        lead: "Sammy van Andel (Voorzitter)",
        members: ["Sammy van Andel", "Lisa Mars", "Thema-experts"],
        status: "voorbereiding",
        mandate: "Conceptprogramma tijdig gereed voor amendering op de ALV",
        progressNotes: "Thematische enquêtes onder leden uitgezet ter voorbereiding op de actualisatie."
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanFourYearCycle || !Array.isArray(db.chairmanFourYearCycle) || db.chairmanFourYearCycle.length === 0) {
    db.chairmanFourYearCycle = [
      {
        year: 1,
        label: "Jaar 1 (Post-Verkiezingen)",
        focus: "Startgesprek met fractie, inwerken fractieleden, evaluatie verkiezingscampagne en borgen verkiezingsprogramma in coalitieakkoord.",
        status: "afgerond",
        milestones: [
          { text: "Startgesprek met de fractie gevoerd over ambities en communicatie", done: true },
          { text: "Campagne-evaluatie besproken in het partijbestuur en op de ALV", done: true },
          { text: "Statuten en huishoudelijk reglement gecontroleerd op naleving", done: true }
        ]
      },
      {
        year: 2,
        label: "Jaar 2 (Beleid & Ontwikkeling)",
        focus: "Scholing en competentieontwikkeling fractieleden, thematische bijeenkomsten met inwoners, jaarlijkse functioneringsgesprekken.",
        status: "afgerond",
        milestones: [
          { text: "Jaarlijkse voortgangsgesprekken met alle raadsleden afgerond", done: true },
          { text: "Communicatieteam en website vernieuwd", done: true },
          { text: "Dorpsbezoeken en netwerkbijeenkomsten georganiseerd", done: true }
        ]
      },
      {
        year: 3,
        label: "Jaar 3 (Tussenbalans & Talent)",
        focus: "Tussenbalans opmaken na 2 jaar, permanente scoutingscommissie activeren, start voorbereiding verkiezingsprogramma.",
        status: "actief",
        milestones: [
          { text: "Tussenbalans opgemaakt met de fractie (ambities & inwonerscontact)", done: true },
          { text: "Scoutingscommissie gestart met inventarisatie nieuw talent", done: true },
          { text: "Instelling programmacommissie voorbereid voor de ALV", done: true }
        ]
      },
      {
        year: 4,
        label: "Jaar 4 (Verkiezingsjaar & Campagne)",
        focus: "Campagneorganisatie inrichten, kandidatenlijst opstellen, verkiezingsprogramma vaststellen op ALV, piek in bestuursinzet.",
        status: "gepland",
        milestones: [
          { text: "Campagneteam en campagneleider aangesteld", done: false },
          { text: "Kandidatenlijst samengesteld en goedgekeurd door ALV", done: false },
          { text: "Verkiezingsprogramma vastgesteld en campagne uitgerold", done: false }
        ]
      }
    ];
    saveDb(db);
  }

  if (!db.chairmanIntegrity) {
    db.chairmanIntegrity = {
      codeOfConductAdopted: true,
      codeOfConductAdoptedDate: "2023-11-15",
      whistleblowerContact: "Vertrouwenspersoon & Partijvoorzitter",
      integrityPrinciples: [
        "Transparantie over nevenfuncties en financiële belangen van bestuurs- en fractieleden",
        "Geen aanvaarding van giften of uitnodigingen boven € 50,- zonder melding in het giftenregister",
        "Voorbeeldfunctie: eerlijk, oprecht, aanspreekbaar en integer handelen conform statuten",
        "Strikte geheimhouding van vertrouwelijke fractie- en bestuursberaadslagingen",
        "Gelijke kansen, respectvolle omgangsvormen en nul tolerantie voor grensoverschrijdend gedrag"
      ],
      reports: [
        {
          id: "int-rep-001",
          date: "2026-05-12",
          subject: "Nevenfunctie raadslid gemeld conform gedragscode",
          status: "afgehandeld",
          resolution: "Bestuur heeft geoordeeld dat er geen sprake is van belangenverstrengeling; nevenfunctie geregistreerd in openbaar register gemeente Steenwijkerland."
        }
      ]
    };
    saveDb(db);
  }

  if (!db.chairmanNetwork) {
    db.chairmanNetwork = {
      colleagueChairs: [
        { party: "PvdA Steenwijkerland", contactPerson: "Voorzitter PvdA", lastContact: "2026-06-12", notes: "Overleg over integer bestuur en respectvolle debatten in de gemeenteraad." },
        { party: "VVD Steenwijkerland", contactPerson: "Voorzitter VVD", lastContact: "2026-05-18", notes: "Informeel voorzittersgesprek over gemeentelijke herindeling en raadsakkoord." },
        { party: "ChristenUnie Steenwijkerland", contactPerson: "Voorzitter CU", lastContact: "2026-04-20", notes: "Koffieoverleg over maatschappelijke opvang en vrijwilligerswaardering." }
      ],
      communitySignals: [
        {
          id: "sig-001",
          location: "Oldemarkt",
          topic: "Zorgen over verkeersveiligheid en vrachtverkeer door dorpskern",
          receivedDate: "2026-09-02",
          source: "Inwonergesprek tijdens dorpsfeest Oldemarkt",
          status: "doorgespeeld naar fractielid Lisa Mars",
          followUp: "Lisa Mars heeft schriftelijke raadsvragen voorbereid voor de gemeenteraad."
        },
        {
          id: "sig-002",
          location: "Giethoorn / Wanneperveen",
          topic: "Parkeerdruk en toerismedruk in het hoogseizoen",
          receivedDate: "2026-08-15",
          source: "Gesprek met lokale ondernemersvereniging",
          status: "doorgespeeld naar fractievoorzitter Sammy van Andel",
          followUp: "Geagendeerd voor commissievergadering Ruimte & Economie."
        }
      ]
    };
    saveDb(db);
  }

  if (!db.chairmanDailyBoard) {
    db.chairmanDailyBoard = {
      partyName: "Onafhankelijk Steenwijkerland",
      boardTitle: "Bestuur",
      boardSubtitle: "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.",
      pageIntro: "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.",
      status: "Bestuur Compleet & Operationeel",
      chairman: {
        roleTitle: "Partijvoorzitter",
        name: "Sammy van Andel",
        description: "Leidt ALV en bestuursvergaderingen, bewaakt fractierelatie via 5 instrumenten, stuurt commissies aan en is het gezicht naar buiten.",
        bio: "Voorzitter van het bestuur van Onafhankelijk Steenwijkerland. Bewaakt koers, samenhang en verbinding tussen bestuur en fractie.",
        email: "voorzitter@onafhankelijksteenwijkerland.nl",
        phone: "",
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
        panelNote: "U bevindt zich in het Voorzitterpaneel"
      },
      secretary: {
        roleTitle: "Secretaris",
        name: "Anja ter Horst",
        description: "Verantwoordelijk voor correspondentie, notulering ALV, ledenadministratie, KvK/WBTR-formaliteiten en het partijarchief.",
        bio: "Bestuurslid van Onafhankelijk Steenwijkerland. Betrokken bij organisatie, leden en lokale verankering van de partij.",
        email: "secretariaat@onafhankelijksteenwijkerland.nl",
        phone: "",
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
        panelNote: "Eigen beveiligd Secretarispaneel"
      },
      treasurer: {
        roleTitle: "Penningmeester",
        name: "Stef Mars",
        description: "Beheert begroting, kasboek, contributie-inning via Stripe/SEPA, giftenregister en verantwoording naar de kascommissie.",
        bio: "Bestuurslid van Onafhankelijk Steenwijkerland. Met een nuchtere blik en oog voor detail draagt hij bij aan een gezonde partijorganisatie.",
        email: "penningmeester@onafhankelijksteenwijkerland.nl",
        phone: "",
        img: "",
        socials: { instagram: "", facebook: "", linkedin: "" },
        panelNote: "Eigen beveiligd Penningmeesterpaneel"
      },
      additionalMembers: [
        {
          id: "bestuur-algemeen-1",
          roleTitle: "Algemeen Bestuurslid",
          name: "Lid Organisatie & Wijkcontacten",
          description: "Ondersteunt bij wijkcontacten, evenementen en de verbinding met inwoners in Steenwijkerland.",
          bio: "Betrokken bij lokale initiatieven en versterking van de dorpskernen in Steenwijkerland.",
          email: "bestuur@onafhankelijksteenwijkerland.nl",
          phone: "",
          img: "",
          socials: { instagram: "", facebook: "", linkedin: "" }
        }
      ],
      organisatieDocs: [
        {
          id: "doc-statuten",
          titel: "Statuten",
          beschrijving: "Officiële verenigingsstatuten conform de Wet bestuur en toezicht rechtspersonen (WBTR).",
          category: "Statutair",
          fileUrl: "",
          fileName: "statuten_osl.pdf",
          fileSize: "1.2 MB",
          datum: "2026-01-15",
          href: ""
        },
        {
          id: "doc-huishoudelijk",
          titel: "Huishoudelijk Reglement",
          beschrijving: "Interne werkwijzen, rechten van leden, contributiebepalingen en vergaderordes.",
          category: "Reglement",
          fileUrl: "",
          fileName: "huishoudelijk_reglement.pdf",
          fileSize: "850 KB",
          datum: "2026-02-01",
          href: ""
        },
        {
          id: "doc-integriteit",
          titel: "Integriteitscode",
          beschrijving: "Gedragscode en integriteitsprotocol voor bestuursleden, fractieleden en kandidaten.",
          category: "Integriteit",
          fileUrl: "",
          fileName: "integriteitscode_osl.pdf",
          fileSize: "420 KB",
          datum: "2026-02-20",
          href: ""
        },
        {
          id: "doc-bestuursreglement",
          titel: "Bestuursreglement",
          beschrijving: "Bevoegdhedenverdeling, besluitvorming, volmachten en protocol tegenstrijdig belang.",
          category: "Bestuurlijk",
          fileUrl: "",
          fileName: "bestuursreglement.pdf",
          fileSize: "620 KB",
          datum: "2026-03-05",
          href: ""
        },
        {
          id: "doc-kandidaatstelling",
          titel: "Kandidaatstellingsreglement",
          beschrijving: "Procedure, selectiecriteria en profielschetsen voor de kieslijst gemeenteraadsverkiezingen.",
          category: "Verkiezingen",
          fileUrl: "",
          fileName: "kandidaatstellingsreglement.pdf",
          fileSize: "510 KB",
          datum: "2026-04-10",
          href: ""
        }
      ]
    };
    saveDb(db);
  } else {
    // Ensure organisatieDocs, pageIntro and boardTitle are always present and migrate legacy LvA defaults
    let updated = false;
    if (db.chairmanDailyBoard.partyName === "Lijst van Andel") {
      db.chairmanDailyBoard.partyName = "Onafhankelijk Steenwijkerland";
      updated = true;
    }
    if (db.chairmanDailyBoard.boardSubtitle && db.chairmanDailyBoard.boardSubtitle.includes("Lijst van Andel")) {
      db.chairmanDailyBoard.boardSubtitle = db.chairmanDailyBoard.boardSubtitle.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland");
      updated = true;
    }
    if (!db.chairmanDailyBoard.boardTitle || db.chairmanDailyBoard.boardTitle === "Dagelijks Bestuur Lijst van Andel" || db.chairmanDailyBoard.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      db.chairmanDailyBoard.boardTitle = "Bestuur";
      updated = true;
    }
    if (!db.chairmanDailyBoard.pageIntro) {
      db.chairmanDailyBoard.pageIntro = db.chairmanDailyBoard.boardSubtitle || "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.";
      updated = true;
    } else if (db.chairmanDailyBoard.pageIntro.includes("Lijst van Andel")) {
      db.chairmanDailyBoard.pageIntro = db.chairmanDailyBoard.pageIntro.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland");
      updated = true;
    }
    for (const memberKey of ["chairman", "secretary", "treasurer"] as const) {
      const m = db.chairmanDailyBoard[memberKey];
      if (m) {
        if (m.bio && m.bio.includes("Lijst van Andel")) { m.bio = m.bio.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland"); updated = true; }
        if (m.email && m.email.includes("@lijstvanandel.nl")) { m.email = m.email.replace(/@lijstvanandel\.nl/g, "@onafhankelijksteenwijkerland.nl"); updated = true; }
      }
    }
    if (Array.isArray(db.chairmanDailyBoard.additionalMembers)) {
      for (const am of db.chairmanDailyBoard.additionalMembers) {
        if (am.email && am.email.includes("@lijstvanandel.nl")) { am.email = am.email.replace(/@lijstvanandel\.nl/g, "@onafhankelijksteenwijkerland.nl"); updated = true; }
        if (am.bio && am.bio.includes("Lijst van Andel")) { am.bio = am.bio.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland"); updated = true; }
      }
    }
    if (!db.chairmanDailyBoard.organisatieDocs || !Array.isArray(db.chairmanDailyBoard.organisatieDocs) || db.chairmanDailyBoard.organisatieDocs.length === 0) {
      db.chairmanDailyBoard.organisatieDocs = [
        {
          id: "doc-statuten",
          titel: "Statuten",
          beschrijving: "Officiële verenigingsstatuten conform de Wet bestuur en toezicht rechtspersonen (WBTR).",
          category: "Statutair",
          fileUrl: "/api/document/view?file=statuten_osl.pdf",
          fileName: "statuten_osl.pdf",
          fileSize: "1.2 MB",
          datum: "2026-01-15",
          href: ""
        },
        {
          id: "doc-huishoudelijk",
          titel: "Huishoudelijk Reglement",
          beschrijving: "Interne werkwijzen, rechten van leden, contributiebepalingen en vergaderordes.",
          category: "Reglement",
          fileUrl: "/api/document/view?file=huishoudelijk_reglement.pdf",
          fileName: "huishoudelijk_reglement.pdf",
          fileSize: "850 KB",
          datum: "2026-02-01",
          href: ""
        },
        {
          id: "doc-integriteit",
          titel: "Integriteitscode",
          beschrijving: "Gedragscode en integriteitsprotocol voor bestuursleden, fractieleden en kandidaten.",
          category: "Integriteit",
          fileUrl: "/api/document/view?file=integriteitscode_osl.pdf",
          fileName: "integriteitscode_osl.pdf",
          fileSize: "420 KB",
          datum: "2026-02-20",
          href: ""
        },
        {
          id: "doc-bestuursreglement",
          titel: "Bestuursreglement",
          beschrijving: "Bevoegdhedenverdeling, besluitvorming, volmachten en protocol tegenstrijdig belang.",
          category: "Bestuurlijk",
          fileUrl: "/api/document/view?file=bestuursreglement.pdf",
          fileName: "bestuursreglement.pdf",
          fileSize: "620 KB",
          datum: "2026-03-05",
          href: ""
        },
        {
          id: "doc-kandidaatstelling",
          titel: "Kandidaatstellingsreglement",
          beschrijving: "Procedure, selectiecriteria en profielschetsen voor de kieslijst gemeenteraadsverkiezingen.",
          category: "Verkiezingen",
          fileUrl: "/api/document/view?file=kandidaatstellingsreglement.pdf",
          fileName: "kandidaatstellingsreglement.pdf",
          fileSize: "510 KB",
          datum: "2026-04-10",
          href: ""
        }
      ];
      updated = true;
    } else {
      // Normalize existing documents to ensure safe streaming URLs and updated OSL filenames
      for (const d of db.chairmanDailyBoard.organisatieDocs) {
        if (d.fileName === "statuten_lijstvanandel.pdf") {
          d.fileName = "statuten_osl.pdf";
          d.fileUrl = "/api/document/view?file=statuten_osl.pdf";
          updated = true;
        } else if (d.fileName === "integriteitscode_lijstvanandel.pdf") {
          d.fileName = "integriteitscode_osl.pdf";
          d.fileUrl = "/api/document/view?file=integriteitscode_osl.pdf";
          updated = true;
        }
        if (d.fileUrl && typeof d.fileUrl === "string" && d.fileUrl.startsWith("/uploads/")) {
          const bname = path.basename(d.fileUrl);
          d.fileUrl = `/api/document/view?file=${encodeURIComponent(bname)}`;
          updated = true;
        }
        if ((!d.fileUrl || d.fileUrl === "#") && d.fileName) {
          d.fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
          updated = true;
        }
        if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
          ensureBestuurDocumentPdf(d.fileName).catch(() => {});
        }
      }
    }

    // Pre-generate all 5 official verifiable documents on disk
    [
      "statuten_osl.pdf",
      "huishoudelijk_reglement.pdf",
      "integriteitscode_osl.pdf",
      "bestuursreglement.pdf",
      "kandidaatstellingsreglement.pdf"
    ].forEach((fn) => {
      ensureBestuurDocumentPdf(fn).catch((e) => console.warn(`[STARTUP] Kon ${fn} niet genereren:`, e));
    });

    if (updated) {
      saveDb(db);
    }
  }

  if (!db.stellingSubmissions) {
    db.stellingSubmissions = [];
  }

  if (!db.qrLocations || !Array.isArray(db.qrLocations) || db.qrLocations.length === 0) {
    db.qrLocations = [
      {
        id: "qr_skatebaan",
        name: "Skatebaan Steenwijk",
        slug: "skatebaan-steenwijk",
        stickerText: "Geef je mening tijdens het skaten",
        description: "Stickerlocatie op het bord bij de skatebaan / jongerenontmoetingsplek in Steenwijk.",
        address: "Eesveenseweg, Steenwijk",
        createdAt: "2026-09-01T10:00:00.000Z"
      },
      {
        id: "qr_kroeg_wc",
        name: "WC Café De Markt",
        slug: "wc-cafe-de-markt",
        stickerText: "Geef je mening tijdens de natuurlijke behoefte",
        description: "Sticker op de spiegel of toiletdeur in Café De Markt.",
        address: "Markt 14, Steenwijk",
        createdAt: "2026-09-01T10:00:00.000Z"
      },
      {
        id: "qr_sportpark",
        name: "Kantine Sportpark De Eendracht",
        slug: "sportpark-de-eendracht",
        stickerText: "Geef je mening tijdens de 3e helft",
        description: "Sticker op de bartafel in de sportkantine.",
        address: "Sportpark Eendracht, Steenwijk",
        createdAt: "2026-09-02T10:00:00.000Z"
      },
      {
        id: "qr_bushalte",
        name: "Bushalte NS Station Steenwijk",
        slug: "station-steenwijk",
        stickerText: "Geef je mening tijdens het wachten op de bus",
        description: "Sticker bij het overstapstation Steenwijk.",
        address: "Stationsplein, Steenwijk",
        createdAt: "2026-09-03T10:00:00.000Z"
      }
    ];
    saveDb(db);
  }

  if (!db.stellingen || !Array.isArray(db.stellingen) || db.stellingen.length === 0) {
    db.stellingen = [
      {
        id: "stelling_1",
        title: "Voorrang voor eigen inwoners bij nieuwbouw in Steenwijkerland",
        category: "Wonen",
        description: "Inwoners die al minimaal 3 jaar in onze gemeente wonen moeten voorrang krijgen bij toewijzing van nieuwe betaalbare koop- en huurwoningen in Steenwijkerland.",
        imageUrl: "/assets/woningbouw-prioriteit.jpg",
        type: "swipe",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 500,
        targetLocations: [],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-01T10:00:00.000Z"
      },
      {
        id: "stelling_2",
        title: "Behoud en versterking van lokale zorg- en dorpsvoorzieningen",
        category: "Leefbaarheid",
        description: "Op een schaal van 1 tot 10: Hoe belangrijk vindt u het dat de gemeente extra investeert in dorpshuizen, lokale sportaccommodaties en mobiele zorgpunten in de kleinere kernen?",
        imageUrl: "/assets/dorpen-leefbaarheid.jpg",
        type: "scale",
        scaleMinLabel: "1 - Geen prioriteit",
        scaleMaxLabel: "10 - Zeer hoge prioriteit",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 500,
        targetLocations: [],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-02T10:00:00.000Z"
      },
      {
        id: "stelling_3",
        title: "Geen verhoging van de OZB en lokale lasten voor gezinnen en MKB",
        category: "Financiën & Belastingen",
        description: "De gemeente Steenwijkerland moet de Onroerendezaakbelasting (OZB) en rioolheffing voor inwoners en lokale ondernemers de komende 4 jaar bevriezen.",
        imageUrl: "/assets/stemmen.jpg",
        type: "swipe",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 500,
        targetLocations: [],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-03T10:00:00.000Z"
      },
      {
        id: "stelling_skate",
        title: "Meer verlichting en onderhoud voor jongerenontmoetingsplekken (JOP) & Skatebanen",
        category: "Jeugd & Sport",
        description: "Vind je dat de gemeente Steenwijkerland direct extra budget moet vrijmaken voor schone, veilige en goed verlichte skate- en sportplekken in de avonduren?",
        imageUrl: "/assets/woningbouw-prioriteit.jpg",
        type: "swipe",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 300,
        targetLocations: ["qr_skatebaan"],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-04T10:00:00.000Z"
      },
      {
        id: "stelling_horeca",
        title: "Verruiming van terrastijden en evenementen in het uitgaansleven",
        category: "Horeca & Evenementen",
        description: "Op een schaal van 1 tot 10: Hoe belangrijk vind je het dat cafés en horeca in het weekend meer vrijheid krijgen voor livemuziek en langere terrastijden?",
        imageUrl: "/assets/markt-steenwijk.jpg",
        type: "scale",
        scaleMinLabel: "1 - Onbelangrijk",
        scaleMaxLabel: "10 - Zeer belangrijk",
        startDate: "2026-09-01",
        deadlineDate: "2026-12-31",
        maxParticipants: 250,
        targetLocations: ["qr_kroeg_wc"],
        showInPwaAndApp: true,
        active: true,
        createdAt: "2026-09-04T10:00:00.000Z"
      }
    ];
    saveDb(db);
  }

  if (!db.loginBenefits || !Array.isArray(db.loginBenefits) || db.loginBenefits.length === 0) {
    db.loginBenefits = JSON.parse(JSON.stringify(DEFAULT_LOGIN_BENEFITS));
    saveDb(db);
  }
  if (!db.loginSettings || typeof db.loginSettings !== "object") {
    db.loginSettings = JSON.parse(JSON.stringify(DEFAULT_LOGIN_SETTINGS));
    saveDb(db);
  }
  if (!db.loginImages || !Array.isArray(db.loginImages)) {
    db.loginImages = [];
    saveDb(db);
  }
  if (!db.speerpunten || !Array.isArray(db.speerpunten) || db.speerpunten.length === 0) {
    db.speerpunten = JSON.parse(JSON.stringify(DEFAULT_SPEERPUNTEN));
    saveDb(db);
  }

  isInitialDbSeeded = true;
  return db;
}

export function saveDb(data: any) {
  saveDbToSqlite(data);
  if (isInitialDbSeeded) {
    invalidatePublicSiteSnapshot(data);
  }
}
