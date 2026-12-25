import path from "path";
import bcrypt from "bcryptjs";
import { syncWijkenWithBuurtkaart } from "../data/defaultWijken.js";
import { DEFAULT_FRACTIELEDEN } from "../data/fractieleden.js";
import { DEFAULT_SPEERPUNTEN } from "../data/defaultSpeerpunten.js";
import {
  DEFAULT_LOGIN_BENEFITS,
  DEFAULT_LOGIN_SETTINGS,
} from "../data/loginBenefits.js";
import { LEGAL_DOCUMENTS } from "../data/legalDocuments.js";
import { invalidatePublicSiteSnapshot } from "./siteSnapshotCache.js";
import { getDbFromSqlite, getRawSqliteDb, saveDbToSqlite } from "./sqliteDatabase.js";
import { ensureBestuurDocumentPdf } from "./organizationDocService.js";
import {
  getEffectivePartySettings,
  isBlankPartySeedMode,
  withoutFictionalIban,
  type PublicPartySettings,
} from "./partySettingsService.js";
import { buildHoogeveenWijkenRecords } from "./wijkDistributionService.js";
import { MIN_ADMIN_PASSWORD_LENGTH, getUsableAdminPassword } from "./publicPasswords.js";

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

/** Lijsten die altijd als array moeten bestaan. Een lege lijst blijft leeg. */
const LIST_KEYS = [
  "users",
  "videos",
  "podcasts",
  "events",
  "belafspraken",
  "contactMessages",
  "newsletterSubscribers",
  "newsletters",
  "eventTickets",
  "eventCancellations",
  "councilAgendaTopics",
  "customDossiers",
  "councilResearchItems",
  "faqs",
  "documents",
  "stemgedrag",
  "speerpunten",
  "stellingen",
  "stellingSubmissions",
  "qrLocations",
  "loginImages",
  "treasurerAccounts",
  "treasurerInvoices",
  "treasurerAfdrachten",
  "treasurerBudget",
  "secretaryMeetings",
  "secretaryActions",
  "chairmanFractieInterviews",
  "chairmanCoffeeChats",
  "chairmanFractieAttendances",
  "chairmanCommittees",
  "chairmanFourYearCycle",
  "fractieleden",
  "news",
  "categories",
  "secretaryYearcycle",
  "loginBenefits",
];

function ensureLists(db: any): boolean {
  let changed = false;
  for (const key of LIST_KEYS) {
    if (!Array.isArray(db[key])) {
      db[key] = [];
      changed = true;
    }
  }
  return changed;
}

/**
 * Maakt alleen een eerste beheerder aan als ADMIN_PASSWORD een eigen, veilig wachtwoord bevat.
 * Andere accounts (penningmeester, secretaris, voorzitter) maakt de beheerder zelf aan.
 */
function ensureAdminAccount(db: any, settings: PublicPartySettings): boolean {
  if (db.users.some((u: any) => u.role === "admin" || u.username === "admin")) return false;

  const adminPassword = getUsableAdminPassword();
  if (!adminPassword) {
    console.warn(
      `[SECURITY] Er is nog geen beheerdersaccount. Zet in het .env-bestand een eigen ADMIN_PASSWORD van minimaal ${MIN_ADMIN_PASSWORD_LENGTH} tekens en herstart de site, of volg stap 10 in README.md.`
    );
    return false;
  }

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
    password: bcrypt.hashSync(adminPassword, 12),
    newsletterSubscribed: true,
  });
  console.log("[SECURITY] Beheerdersaccount 'admin' aangemaakt met ADMIN_PASSWORD.");
  return true;
}

/**
 * Vaste basisinhoud voor een gloednieuwe OSL-installatie: profielen, speerpunten, categorieën,
 * loginteksten en lege jaarplanningen. Bevat geen voorbeeldrecords zoals facturen, berichten of notulen.
 * Wordt één keer gezet, zodat iets wat later wordt verwijderd niet terugkomt.
 */
function applyFirstInstallContent(db: any, settings: PublicPartySettings) {
  const base: Record<string, any[]> = {
    fractieleden: DEFAULT_FRACTIELEDEN,
    speerpunten: DEFAULT_SPEERPUNTEN,
    categories: DEFAULT_CATEGORIES,
    loginBenefits: DEFAULT_LOGIN_BENEFITS,
    secretaryYearcycle: DEFAULT_SECRETARY_YEARCYCLE,
    chairmanFourYearCycle: DEFAULT_FOUR_YEAR_CYCLE,
  };
  for (const [key, items] of Object.entries(base)) {
    if (db[key].length === 0) db[key] = structuredClone(items);
  }
  db.membershipSettings = buildDefaultMembershipSettings(settings);
  db.chairmanDailyBoard = structuredClone(DEFAULT_DAILY_BOARD);
}

const DEFAULT_CATEGORIES = [
  { id: "cat-1", name: "Politiek", slug: "politiek", description: "Standpunten, moties en raadsdebatten van de fractie", color: "#EAB308" },
  { id: "cat-2", name: "Media", slug: "media", description: "Interviews, artikelen en optredens in de media", color: "#143627" },
  { id: "cat-3", name: "Wijken & Kernen", slug: "wijken-en-kernen", description: "Lokaal nieuws uit de wijken en dorpen in Steenwijkerland", color: "#3d5a80" },
  { id: "cat-4", name: "Woningbouw", slug: "woningbouw", description: "Huisvesting, woningmarkt en nieuwbouw voor inwoners", color: "#d4a373" },
  { id: "cat-5", name: "Evenementen", slug: "evenementen", description: "Inloopavonden, bijeenkomsten en acties", color: "#e76f51" },
  { id: "cat-6", name: "Algemeen", slug: "algemeen", description: "Algemene mededelingen van Onafhankelijk Steenwijkerland", color: "#6c757d" }
];

const DEFAULT_SECRETARY_YEARCYCLE = [
  {
    quarter: "Q1",
    title: "Voorjaars-ALV, Jaarrekening & Decharge",
    period: "Januari - Maart",
    status: "gepland",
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
    status: "gepland",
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
    status: "gepland",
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

const DEFAULT_FOUR_YEAR_CYCLE = [
  {
    year: 1,
    label: "Jaar 1 (Post-Verkiezingen)",
    focus: "Startgesprek met fractie, inwerken fractieleden, evaluatie verkiezingscampagne en borgen verkiezingsprogramma in coalitieakkoord.",
    status: "gepland",
    milestones: [
      { text: "Startgesprek met de fractie gevoerd over ambities en communicatie", done: false },
      { text: "Campagne-evaluatie besproken in het partijbestuur en op de ALV", done: false },
      { text: "Statuten en huishoudelijk reglement gecontroleerd op naleving", done: false }
    ]
  },
  {
    year: 2,
    label: "Jaar 2 (Beleid & Ontwikkeling)",
    focus: "Scholing en competentieontwikkeling fractieleden, thematische bijeenkomsten met inwoners, jaarlijkse functioneringsgesprekken.",
    status: "gepland",
    milestones: [
      { text: "Jaarlijkse voortgangsgesprekken met alle raadsleden afgerond", done: false },
      { text: "Communicatieteam en website vernieuwd", done: false },
      { text: "Dorpsbezoeken en netwerkbijeenkomsten georganiseerd", done: false }
    ]
  },
  {
    year: 3,
    label: "Jaar 3 (Tussenbalans & Talent)",
    focus: "Tussenbalans opmaken na 2 jaar, permanente scoutingscommissie activeren, start voorbereiding verkiezingsprogramma.",
    status: "gepland",
    milestones: [
      { text: "Tussenbalans opgemaakt met de fractie (ambities & inwonerscontact)", done: false },
      { text: "Scoutingscommissie gestart met inventarisatie nieuw talent", done: false },
      { text: "Instelling programmacommissie voorbereid voor de ALV", done: false }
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

const DEFAULT_DAILY_BOARD = {
  partyName: "Onafhankelijk Steenwijkerland",
  boardTitle: "Bestuur",
  boardSubtitle: "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.",
  pageIntro: "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.",
  status: "Samenstelling nog in te vullen",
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
    name: "Nog in te vullen",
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
  additionalMembers: [],
  organisatieDocs: []
};

function buildDefaultMembershipSettings(settings: PublicPartySettings) {
  return {
    enabled: true,
    amount: 12.00,
    currency: "eur",
    interval: "year",
    productName: "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)",
    description: "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)",
    requirePaymentAtRegistration: true,
    bankIban: settings.donationIban || "",
    bankAccountName: "Onafhankelijk Steenwijkerland",
    manualPaymentAmount: 25.00,
    popupEnabled: true,
    popupDelaySeconds: 90,
    popupTitle: "Lukt het lid worden niet?",
    popupText: "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op.",
    updatedAt: new Date().toISOString()
  };
}

export function getDb() {
  const db = getDbFromSqlite();
  if (isInitialDbSeeded || !getRawSqliteDb()) {
    ensureLists(db);
    return db;
  }

  // Clean starter mode for new partner parties (e.g. PARTY_SEED_MODE=blank, Echt Hoogeveen, NotuBiz)
  if (db.partySeededClean || isBlankPartySeedMode()) {
    const settings = getEffectivePartySettings();
    const starter = buildCleanPartyStarterData(settings);
    let mutated = false;

    if (ensureLists(db)) mutated = true;
    if (!db.partySeededClean) {
      // Alleen bij de eerste start: wat later wordt verwijderd, komt niet terug
      for (const key of ["fractieleden", "news", "categories", "loginBenefits"] as const) {
        if (db[key].length === 0) db[key] = starter[key];
      }
      db.partySeededClean = true;
      mutated = true;
    }
    if (!Array.isArray(db.wijken)) {
      db.wijken = settings.mapPreset === "hoogeveen" ? buildHoogeveenWijkenRecords() : [];
      mutated = true;
    } else if (db.wijken.length === 0 && settings.mapPreset === "hoogeveen") {
      db.wijken = buildHoogeveenWijkenRecords();
      mutated = true;
    }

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
    if (!db.loginSettings || typeof db.loginSettings !== "object") {
      db.loginSettings = starter.loginSettings;
      mutated = true;
    }

    if (ensureAdminAccount(db, settings)) mutated = true;

    isInitialDbSeeded = true;
    if (mutated) {
      saveDb(db);
    }
    return db;
  }

  const settings = getEffectivePartySettings();
  const isFirstInstall = !db.membershipSettings && !db.chairmanDailyBoard;
  let changed = ensureLists(db);

  if (isFirstInstall) {
    applyFirstInstallContent(db, settings);
    changed = true;
  }

  // Ensure all existing events have shortDescription
  db.events.forEach((e: any) => {
    if (!e.shortDescription && e.description) {
      e.shortDescription = e.description.replace(/<[^>]*>/g, "").substring(0, 160);
      changed = true;
    }
  });

  if (settings.mapPreset === "steenwijkerland") {
    // Ensure database is populated and synchronized with the official 42 Buurtkaart units (excluding Groot binnenwater)
    db.wijken = syncWijkenWithBuurtkaart(db.wijken || []);
    changed = true;
  } else if (!Array.isArray(db.wijken)) {
    db.wijken = [];
    changed = true;
  }

  // Ensure legal documents under "Juridisch & Privacy" exist in db.documents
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
      changed = true;
    }
  });

  if (!db.membershipSettings) {
    db.membershipSettings = buildDefaultMembershipSettings(settings);
    changed = true;
  } else {
    // Ensure fallback fields exist and migrate legacy brand defaults on existing db.membershipSettings
    if (db.membershipSettings.productName === "Lidmaatschap Lijst van Andel (1 jaar)") { db.membershipSettings.productName = "Lidmaatschap Onafhankelijk Steenwijkerland (1 jaar)"; changed = true; }
    if (db.membershipSettings.description === "Jaarlijkse partijcontributie voor leden van Lijst van Andel") { db.membershipSettings.description = "Jaarlijkse partijcontributie voor leden van Onafhankelijk Steenwijkerland (OSL)"; changed = true; }
    if (db.membershipSettings.bankIban === undefined) { db.membershipSettings.bankIban = settings.donationIban || ""; changed = true; }
    if (db.membershipSettings.bankAccountName === undefined || db.membershipSettings.bankAccountName === "Lijst van Andel") { db.membershipSettings.bankAccountName = "Onafhankelijk Steenwijkerland"; changed = true; }
    if (db.membershipSettings.manualPaymentAmount === undefined) { db.membershipSettings.manualPaymentAmount = 25.00; changed = true; }
    if (db.membershipSettings.popupEnabled === undefined) { db.membershipSettings.popupEnabled = true; changed = true; }
    if (db.membershipSettings.popupDelaySeconds === undefined) { db.membershipSettings.popupDelaySeconds = 90; changed = true; }
    if (db.membershipSettings.popupTitle === undefined) { db.membershipSettings.popupTitle = "Lukt het lid worden niet?"; changed = true; }
    if (db.membershipSettings.popupText === undefined) { db.membershipSettings.popupText = "U kunt ook €25,00 overmaken naar ons rekeningnummer {iban} (t.n.v. {accountName}) en in de omschrijving uw e-mailadres en telefoonnummer zetten. Wij nemen dan contact met u op."; changed = true; }
  }

  // Het verzonnen standaardrekeningnummer mag niet als betaalgegeven op de site blijven staan
  if (db.membershipSettings.bankIban && !withoutFictionalIban(db.membershipSettings.bankIban)) {
    db.membershipSettings.bankIban = "";
    changed = true;
  }

  if (db.treasurerKascommissie?.reportFileName === "kascommissie_verslag_lijstvanandel_boekjaar2025.pdf") {
    db.treasurerKascommissie.reportFileName = "kascommissie_verslag_osl_boekjaar2025.pdf";
    changed = true;
  }

  if (db.chairmanDailyBoard) {
    // Ensure pageIntro and boardTitle are present and migrate legacy LvA defaults
    if (db.chairmanDailyBoard.partyName === "Lijst van Andel") {
      db.chairmanDailyBoard.partyName = "Onafhankelijk Steenwijkerland";
      changed = true;
    }
    if (db.chairmanDailyBoard.boardSubtitle && db.chairmanDailyBoard.boardSubtitle.includes("Lijst van Andel")) {
      db.chairmanDailyBoard.boardSubtitle = db.chairmanDailyBoard.boardSubtitle.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland");
      changed = true;
    }
    if (!db.chairmanDailyBoard.boardTitle || db.chairmanDailyBoard.boardTitle === "Dagelijks Bestuur Lijst van Andel" || db.chairmanDailyBoard.boardTitle === "Dagelijks Bestuur Onafhankelijk Steenwijkerland") {
      db.chairmanDailyBoard.boardTitle = "Bestuur";
      changed = true;
    }
    if (!db.chairmanDailyBoard.pageIntro) {
      db.chairmanDailyBoard.pageIntro = db.chairmanDailyBoard.boardSubtitle || "Het bestuur bewaakt de koers van Onafhankelijk Steenwijkerland (OSL), zorgt voor een gezonde organisatie en vormt de schakel tussen leden, fractie en samenleving.";
      changed = true;
    } else if (db.chairmanDailyBoard.pageIntro.includes("Lijst van Andel")) {
      db.chairmanDailyBoard.pageIntro = db.chairmanDailyBoard.pageIntro.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland");
      changed = true;
    }
    for (const memberKey of ["chairman", "secretary", "treasurer"] as const) {
      const m = db.chairmanDailyBoard[memberKey];
      if (m) {
        if (m.bio && m.bio.includes("Lijst van Andel")) { m.bio = m.bio.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland"); changed = true; }
        if (m.email && m.email.includes("@lijstvanandel.nl")) { m.email = m.email.replace(/@lijstvanandel\.nl/g, "@onafhankelijksteenwijkerland.nl"); changed = true; }
      }
    }
    if (Array.isArray(db.chairmanDailyBoard.additionalMembers)) {
      for (const am of db.chairmanDailyBoard.additionalMembers) {
        if (am.email && am.email.includes("@lijstvanandel.nl")) { am.email = am.email.replace(/@lijstvanandel\.nl/g, "@onafhankelijksteenwijkerland.nl"); changed = true; }
        if (am.bio && am.bio.includes("Lijst van Andel")) { am.bio = am.bio.replace(/Lijst van Andel/g, "Onafhankelijk Steenwijkerland"); changed = true; }
      }
    }
    // Normalize existing documents to ensure safe streaming URLs and updated OSL filenames
    for (const d of db.chairmanDailyBoard.organisatieDocs || []) {
      if (d.fileName === "statuten_lijstvanandel.pdf") {
        d.fileName = "statuten_osl.pdf";
        d.fileUrl = "/api/document/view?file=statuten_osl.pdf";
        changed = true;
      } else if (d.fileName === "integriteitscode_lijstvanandel.pdf") {
        d.fileName = "integriteitscode_osl.pdf";
        d.fileUrl = "/api/document/view?file=integriteitscode_osl.pdf";
        changed = true;
      }
      if (d.fileUrl && typeof d.fileUrl === "string" && d.fileUrl.startsWith("/uploads/")) {
        const bname = path.basename(d.fileUrl);
        d.fileUrl = `/api/document/view?file=${encodeURIComponent(bname)}`;
        changed = true;
      }
      if ((!d.fileUrl || d.fileUrl === "#") && d.fileName) {
        d.fileUrl = `/api/document/view?file=${encodeURIComponent(path.basename(d.fileName))}`;
        changed = true;
      }
      if (d.fileName && d.fileName.toLowerCase().endsWith(".pdf")) {
        ensureBestuurDocumentPdf(d.fileName).catch(() => {});
      }
    }
  }

  if (!db.loginSettings || typeof db.loginSettings !== "object") {
    db.loginSettings = structuredClone(DEFAULT_LOGIN_SETTINGS);
    changed = true;
  }

  if (ensureAdminAccount(db, settings)) changed = true;

  isInitialDbSeeded = true;
  if (changed) {
    saveDb(db);
  }
  return db;
}

export function saveDb(data: any) {
  saveDbToSqlite(data);
  if (isInitialDbSeeded) {
    invalidatePublicSiteSnapshot(data);
  }
}
