import { hoofdstukken, type Hoofdstuk, type Standpunt } from "../data/partijprogramma.js";
import {
  OTHER_PARTIES_MANIFESTOS,
  type OtherPartyManifesto,
  type PartyManifestoPassage,
} from "../data/otherPartiesPrograms.js";
import type {
  CouncilAgendaTopic,
  CouncilDocument,
  MatchedStandpunt,
  DocumentMatchedStandpunt,
  TopicStandpuntSummary,
  StandpuntStance,
  OtherPartyStanceItem,
  OtherPartyStanceType,
  FactionControlQuestion,
} from "../types/council.js";

export interface StandpuntBrandingContext {
  partyName: string;
  partyShortName?: string;
  municipalityName?: string;
  isDefaultOsl?: boolean;
}

export interface StandpuntEnrichOptions {
  branding?: StandpuntBrandingContext;
  otherPartiesManifestos?: OtherPartyManifesto[];
  forceRefreshOtherParties?: boolean;
  forceRefreshStandpunten?: boolean;
}

export function isOslBranding(branding?: StandpuntBrandingContext): boolean {
  if (!branding) return true;
  if (branding.isDefaultOsl === false) return false;
  const pName = String(branding.partyName || "").trim().toLowerCase();
  const muni = String(branding.municipalityName || "").trim().toLowerCase();
  if (pName && pName !== "onafhankelijk steenwijkerland") return false;
  if (muni && muni !== "steenwijkerland") return false;
  return true;
}

export function formatBrandingPartyLabel(branding?: StandpuntBrandingContext): string {
  if (!branding || isOslBranding(branding)) {
    return "Onafhankelijk Steenwijkerland (OSL)";
  }
  const name = String(branding.partyName || "").trim() || "Onze fractie";
  const short = String(branding.partyShortName || "").trim();
  if (short && short.toLowerCase() !== name.toLowerCase()) {
    return `${name} (${short})`;
  }
  return name;
}

export function applyPartyBrandingToText(text: string, branding?: StandpuntBrandingContext): string {
  if (!text || isOslBranding(branding)) return text;
  const partyName = String(branding?.partyName || "").trim() || "Onze fractie";
  const partyShort = String(branding?.partyShortName || "").trim() || partyName;
  const partyLabel = formatBrandingPartyLabel(branding);
  const municipalityName = String(branding?.municipalityName || "").trim() || "de gemeente";

  return text
    .replace(/Onafhankelijk Steenwijkerland\s*\(OSL\)/gi, partyLabel)
    .replace(/Onafhankelijk Steenwijkerland/gi, partyName)
    .replace(/\bOSL\b/g, partyShort)
    .replace(/Steenwijkerlandse/gi, "lokale")
    .replace(/Steenwijkerland/gi, municipalityName)
    .replace(/\bzoals veldverlichting voor FC Oldemarkt\b/gi, "zoals veldverlichting en sportaccommodaties")
    .replace(/\bWeerribben-Wieden\b/gi, `natuurgebieden in ${municipalityName}`);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const phraseRegexCache = new Map<string, RegExp>();

/**
 * Exact Unicode word-boundary phrase match.
 * Prevents substring false positives such as "gericht" matching inside "gebiedsgerichte",
 * "steenwijk" matching inside "Steenwijkerland", "station" inside "Transportverdeelstation",
 * or "beleid" inside "Onderwijsachterstandenbeleid".
 */
export function hasExactPhrase(text: string, phrase: string): boolean {
  if (!text || !phrase) return false;
  const normalized = phrase.trim().toLowerCase();
  if (!normalized) return false;
  let rx = phraseRegexCache.get(normalized);
  if (!rx) {
    const escaped = escapeRegExp(normalized).replace(/\s+/g, "\\s+");
    rx = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "iu");
    phraseRegexCache.set(normalized, rx);
  }
  return rx.test(text);
}

/**
 * Generic Dutch stop words, policy/process words, adjectives, and standalone place names
 * that MUST NEVER independently trigger a party standpoint match.
 */
const GENERIC_NOISE_WORDS = new Set<string>([
  // Common Dutch stopwords & function words
  "voor", "door", "naar", "over", "onze", "zijn", "haar", "wordt", "hebben", "geen",
  "niet", "moet", "willen", "steunt", "vindt", "alle", "deze", "waar", "gezien", "worden",
  "zullen", "kunnen", "onder", "tegen", "meer", "minder", "eigen", "ander", "andere",
  "binnen", "buiten", "tussen", "zonder", "tevens", "mede", "hier", "daar", "waarin",
  "waarbij", "echte", "echt", "goede", "goed", "beter", "betere", "beste", "sterk",
  "sterke", "grote", "kleine", "hoge", "lage", "vaste", "volledig", "direct", "snel",
  "snelle", "sneller", "hard", "harde", "helder", "heldere", "modern", "moderne",
  "slim", "slimme", "eerlijk", "eerlijke", "nuchter", "nuchtere", "betaalbaar",
  "betaalbare", "toegankelijk", "toegankelijke", "gezond", "gezonde", "vitaal", "vitale",
  "aangenaam", "aangename", "bruisend", "levendig", "levendige", "kwalitatief", "slank",
  "slanke", "radicaal", "transparant", "transparante", "proportioneel", "proportionele",
  "zichtbaar", "zichtbare", "gericht", "gerichte", "tijdelijk", "tijdelijke", "bestaande",
  "nieuwe", "nieuw", "nodig", "nodige", "weerbaar", "weerbare", "waardig", "waardige",
  "avontuurlijk", "traditioneel", "traditionele", "menselijk", "menselijke", "iconisch",
  "iconische", "actief", "actieve", "bindend", "bindende", "gekozen", "zelfstandig",
  "zelfstandige", "risicovol", "risicovolle", "onbetaalbaar", "onbetaalbare", "onveilig",
  "onveilige", "fijnmazig", "supersnel", "supersnelle", "verantwoordelijk",
  "verantwoordelijke", "dienstbaar", "dienstbare", "verplicht", "verplichte",
  // Generic municipal/policy/process words
  "aanpak", "aanpakken", "beleid", "gemeente", "gemeentelijk", "gemeentelijke",
  "lokaal", "lokale", "regionaal", "regionale", "samenwerking", "samenwerken",
  "inwoners", "inwoner", "burger", "burgers", "controle", "steun", "steunen",
  "ruimte", "regie", "focus", "basis", "kader", "kaders", "plan", "plannen",
  "project", "projecten", "programma", "initiatief", "initiatieven", "ontwikkeling",
  "ontwikkelingen", "maatregel", "maatregelen", "voorstel", "besluit", "raad",
  "gemeenteraad", "college", "overheid", "organisatie", "organisaties", "sector",
  "kosten", "waarde", "kwaliteit", "voorziening", "voorzieningen", "beschermen",
  "bescherming", "herstellen", "herstel", "behoud", "behouden", "verbeteren",
  "verbetering", "versterken", "stimuleren", "faciliteren", "waarborg", "waarborgen",
  "oplossen", "stoppen", "schrappen", "sluiting", "afstand", "grip", "strijd",
  "investeren", "beslissen", "maken", "makkelijker", "veilig", "veiligheid",
  "vrijheid", "gebruik", "instrument", "systeem", "contact", "onderdeel",
  "gemeenschap", "verantwoordelijkheid", "binding", "voorrang", "drempels",
  "regels", "eisen", "voorwaarden", "knelpunten", "plekken", "stads", "dorps",
  "wijken", "kernen", "gebied", "gebieden", "zeggenschap", "subsidie", "subsidies",
  "opvang", "locatie", "locaties", "zorg", "onderwijs", "natuur", "energie",
  "verkeer", "wonen", "bouwen", "economie", "cultuur", "identiteit", "technologie",
  "mobiliteit", "leefkwaliteit", "openbaar", "openbare", "straat", "land",
  "nederland", "nederlandse", "nederlands", "haag", "den haag", "europa",
  "toekomst", "perspectief", "balans", "aanbod", "aanpassing", "uitvoering",
  "verslag", "rapport", "nota", "visie", "brief", "motie", "amendement", "bijlage",
  // Standalone municipality, region, and village names
  "steenwijk", "steenwijkerland", "giethoorn", "blokzijl", "vollenhove", "oldemarkt",
  "zuidveen", "ossenzijl", "sint jansklooster", "wanneperveen", "paasloo", "kallenkote",
  "tuk", "scheerwolde", "kadoelen", "kalenberg", "dwarsgracht", "belt-schutsloot",
  "eesveen", "willemsoord", "overijssel", "noordwest-overijssel", "ijsselland",
  "zwolle", "staphorst", "kampen", "zwartewaterland", "hoogeveen", "hollandscheveld",
]);

export function isGenericNoiseWord(word: string): boolean {
  const normalized = String(word || "").trim().toLowerCase();
  if (!normalized || normalized.length < 3) return true;
  return GENERIC_NOISE_WORDS.has(normalized);
}

/**
 * Purely procedural agenda items (opening, announcements, minutes, closing)
 * should not receive automatic political standpoint matches.
 */
export function isProceduralAgendaItem(title: string): boolean {
  const cleaned = String(title || "")
    .toLowerCase()
    .replace(/^\s*(?:\d+(?:\.\d+)*|[a-z])[.):\s-]+/i, "")
    .trim();
  if (!cleaned) return true;

  const proceduralPatterns = [
    /^opening\b/,
    /^sluiting\b/,
    /^vaststellen\s+(?:van\s+de\s+)?(?:agenda|besluitenlijst|notulen|verslag)\b/,
    /^ingekomen\s+stukken\b/,
    /^mededelingen\b/,
    /^rondvraag\b/,
    /^vragen(?:half)?uur\b/,
    /^spreekrecht\b/,
    /^hamerstukken\b/,
    /^toezeggingenlijst\b/,
    /^lange\s+termijn\s*agenda\b/,
    /^afscheid\s+(?:en\s+)?(?:installatie|benoeming)\b/,
  ];

  return proceduralPatterns.some((rx) => rx.test(cleaned));
}

function matchesAnyAnchor(text: string, anchors: string[]): boolean {
  return anchors.some((a) => hasExactPhrase(text, a));
}

const ASYLUM_ANCHORS = [
  "asiel", "asielzoeker", "asielzoekers", "azc", "asielopvang", "asielzoekerscentrum",
  "noodopvang", "crisisnoodopvang", "spreidingswet", "coa", "vluchteling", "vluchtelingen",
  "vluchtelingenopvang", "statushouder", "statushouders", "broekslagen", "groot verlaat",
  "oekraïne", "oekraïense ontheemden", "ontheemden", "inburgering", "migratie", "integratieproject",
];

const CAMERA_ANCHORS = [
  "camera", "cameratoezicht", "camera's", "bewakingscamera", "videotoezicht", "anpr",
];

const ACTIVISM_ANCHORS = [
  "activisme", "activistisch", "activistische", "milieuactivisme", "ideologisch",
  "ideologische", "ngo", "klimaatactivisme", "vlaggenprotocol", "regenboog", "woke",
];

/**
 * Hard domain-anchor guard for sensitive chapters and standpoints.
 * Guarantees that e.g. asylum (H3), cameras (H2.3/H10.10), NS station (H4.13),
 * SDGs/globalism (H1.8/H1.9), or tech/data privacy (H10) can NEVER be attached
 * to unrelated proposals by either deterministic rules or AI scans.
 */
export function passesStandpointDomainGuard(
  hoofdstukNr: number,
  standpuntNr: number,
  text: string
): boolean {
  const t = String(text || "").toLowerCase();
  if (!t.trim()) return false;

  // Chapter 1 sensitive standpoints
  if (hoofdstukNr === 1) {
    if (standpuntNr === 8 || standpuntNr === 9) {
      return matchesAnyAnchor(t, [
        "sdg", "sdg's", "globalistisch", "globalisme", "agenda 2030",
        "sustainable development", "global goals", "verenigde naties", "vn-doelen", "wef",
      ]);
    }
    if (standpuntNr === 10) {
      return matchesAnyAnchor(t, [
        "diversiteitsbeleid", "diversiteit", "inclusiebeleid", "inclusiviteit",
        "regenboog", "regenbooggemeente", "lhbt", "lhbti", "lhbtiq", "diversiteitsquotum",
      ]);
    }
    if (standpuntNr === 11) {
      return matchesAnyAnchor(t, ACTIVISM_ANCHORS);
    }
  }

  // Chapter 2 sensitive standpoints
  if (hoofdstukNr === 2) {
    if (standpuntNr === 3) {
      return matchesAnyAnchor(t, CAMERA_ANCHORS);
    }
    if (standpuntNr === 4) {
      return matchesAnyAnchor(t, [
        "fouilleren", "preventief fouilleren", "veiligheidsrisicogebied", "wapenbezit", "steekwapen", "steekwapens",
      ]);
    }
    if (standpuntNr === 9) {
      return matchesAnyAnchor(t, [
        ...ASYLUM_ANCHORS,
        "opvanglocatie", "opvanglocaties", "maatschappelijke opvang", "daklozenopvang", "verslaafdenopvang",
      ]);
    }
    if (standpuntNr === 11) {
      return matchesAnyAnchor(t, [
        "drugs", "drugscriminaliteit", "drugshandel", "drugslab", "hennep",
        "hennepkwekerij", "ondermijning", "damocles", "damoclesbeleid", "opiumwet",
      ]);
    }
  }

  // Chapter 3: Asiel, Migratie & Integratie
  if (hoofdstukNr === 3) {
    if (standpuntNr === 6) {
      return matchesAnyAnchor(t, [
        "huisvesting", "woningtoewijzing", "sociale huur", "statushouder",
        "statushouders", "volkshuisvesting", "lokale binding", "woonruimteverdeling",
      ]);
    }
    if (standpuntNr === 7) {
      return matchesAnyAnchor(t, [
        "bevolkingsontwikkeling", "bevolkingsgroei", "migratie", "arbeidsmigrant",
        "arbeidsmigranten", "huisvesting arbeidsmigranten", "demografie",
      ]);
    }
    return matchesAnyAnchor(t, ASYLUM_ANCHORS);
  }

  // Chapter 4 sensitive standpoints
  if (hoofdstukNr === 4) {
    if (standpuntNr === 10) {
      return matchesAnyAnchor(t, ["kerkklok", "kerkklokken", "klokgelui", "kerktoren"]);
    }
    if (standpuntNr === 13) {
      return matchesAnyAnchor(t, [
        "ns station", "ns-station", "station steenwijk", "stationsgebouw",
        "stationsgebied steenwijk", "treinstation", "spoorwegstation", "prorail",
      ]);
    }
    if (standpuntNr === 17) {
      return matchesAnyAnchor(t, ACTIVISM_ANCHORS);
    }
    if (standpuntNr === 18) {
      return matchesAnyAnchor(t, [
        "regenboog", "regenbooggemeente", "regenboogvlag", "regenboogzebrapad",
        "diversiteitsbeleid", "inclusiebeleid", "lhbt", "lhbti", "lhbtiq",
      ]);
    }
    if (standpuntNr === 20) {
      return matchesAnyAnchor(t, ["bibliotheek", "bibliotheken", "bieb", "leesbevordering"]);
    }
  }

  // Chapter 8 sensitive standpoints
  if (hoofdstukNr === 8) {
    if (standpuntNr === 9) {
      return matchesAnyAnchor(t, ACTIVISM_ANCHORS);
    }
  }

  // Chapter 9 sensitive standpoints
  if (hoofdstukNr === 9) {
    if (standpuntNr === 3) {
      return matchesAnyAnchor(t, ACTIVISM_ANCHORS);
    }
    if (standpuntNr === 5) {
      return matchesAnyAnchor(t, ["stookverbod", "houtkachel", "houtkachels", "houtstook", "open haard", "stookalert"]);
    }
    if (standpuntNr === 12 || standpuntNr === 13) {
      return matchesAnyAnchor(t, [
        "dierenwelzijn", "dierenwelzijnsbeleid", "dierenbescherming", "dierenambulance",
        "dierenasiel", "huisdieren", "hondenbelasting", "dierenmishandeling",
      ]);
    }
  }

  // Chapter 10: Nieuwe Technologie, Privacy & Vrijheid
  if (hoofdstukNr === 10) {
    if (standpuntNr === 1 || standpuntNr === 11) {
      return matchesAnyAnchor(t, [
        "digitaal loket", "fysiek loket", "contant betalen", "dienstverlening",
        "gemeenteloket", "digitalisering", "toegankelijkheid loket", "balie",
      ]);
    }
    if (standpuntNr === 2) {
      return matchesAnyAnchor(t, ["glasvezel", "breedband", "5g", "digitale infrastructuur", "internetverbinding"]);
    }
    if (standpuntNr === 3) {
      return matchesAnyAnchor(t, ["flexwerkplek", "flexwerkplekken", "co-working", "thuiswerken"]);
    }
    if (standpuntNr === 4) {
      return matchesAnyAnchor(t, [
        "kunstmatige intelligentie", "artificiële intelligentie", "algoritme",
        "algoritmes", "algoritmeregister", "chatgpt", "ai-beleid", "ai-systeem",
      ]);
    }
    if (standpuntNr === 5 || standpuntNr === 6 || standpuntNr === 9) {
      return matchesAnyAnchor(t, [
        "slimme technologie", "smart city", "slimme sensoren", "technologische innovatie",
        "automatisering", "digitalisering", "algoritme", "drones", "autonoom vervoer", "mobiliteitshub",
      ]);
    }
    if (standpuntNr === 7 || standpuntNr === 8) {
      return matchesAnyAnchor(t, [
        "privacy", "avg", "persoonsgegevens", "informatiebeveiliging", "datalek",
        "cybersecurity", "datagebruik", "gegevensbescherming", "bio-audit", "ensia",
      ]);
    }
    if (standpuntNr === 10) {
      return matchesAnyAnchor(t, CAMERA_ANCHORS);
    }
  }

  return true;
}

function samePartyIds(
  stances: OtherPartyStanceItem[] | undefined,
  manifestos: OtherPartyManifesto[]
): boolean {
  if (!Array.isArray(stances) || stances.length !== manifestos.length) return false;
  for (let i = 0; i < manifestos.length; i++) {
    if (stances[i]?.partyId !== manifestos[i]?.partyId) return false;
    if (stances[i]?.partyName !== manifestos[i]?.partyName) return false;
  }
  return true;
}

// Pre-indexed rules and themes connecting council topics & documents to party standpoints
interface PolicyRule {
  id: string;
  hoofdstukNr: number;
  standpuntNr: number;
  stance: StandpuntStance;
  keywords: string[];
  docKeywords?: string[];
  explanation: string;
  weight?: number;
}

const POLICY_RULES: PolicyRule[] = [
  // HOOFDSTUK 1: Democratie, Bestuur & Lokale Autonomie
  {
    id: "h1_referendum",
    hoofdstukNr: 1,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["referendum", "volksraadpleging", "stembusuitspraak", "burgerraadpleging", "referenda"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) is voorstander van bindende lokale referenda zodat inwoners zelf direct beslissen over ingrijpende kwesties.",
    weight: 10,
  },
  {
    id: "h1_participatie",
    hoofdstukNr: 1,
    standpuntNr: 3,
    stance: "positief",
    keywords: [
      "burgerparticipatie", "inwonersparticipatie", "inspraak", "dorpsraad", "wijkraad",
      "dorpsraden", "inloopavond", "omwonendenberaad", "samenspraak", "zienswijzen", "inspraakreactie",
    ],
    docKeywords: ["inspraak", "zienswijzen", "participatieverslag", "inspraaknota"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) eist echte burgerparticipatie vooraf en versterking van wijk- en dorpsraden in plaats van schijninspraak achteraf.",
    weight: 8,
  },
  {
    id: "h1_kerntaken",
    hoofdstukNr: 1,
    standpuntNr: 4,
    stance: "positief",
    keywords: [
      "kerntaken", "rekenkamer", "rekenkameronderzoek", "doelmatigheid",
      "rechtmatigheid", "ombudsfunctie", "ombudsfunctionaris", "controleprotocol", "accountantscontrole",
    ],
    explanation: "De gemeente moet zich primair richten op haar kerntaken en openbare verantwoording afleggen via onafhankelijke controle.",
    weight: 8,
  },
  {
    id: "h1_autonomie",
    hoofdstukNr: 1,
    standpuntNr: 6,
    stance: "negatief",
    keywords: [
      "herindeling", "dwangmaatregel", "spreidingswet", "asielquotum", "dwang van rijkswege",
      "opgelegd door rijk", "provinciale dwang", "bovenlokaal dictaat",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wijst externe dwangmaatregelen en inbreuk op de lokale autonomie van Steenwijkerland resoluut af.",
    weight: 10,
  },
  {
    id: "h1_regiosamenwerking",
    hoofdstukNr: 1,
    standpuntNr: 7,
    stance: "genuanceerd",
    keywords: [
      "gemeenschappelijke regeling", "regio ijsselland", "res west-overijssel", "regionale energiestrategie",
      "bovenlokaal overleg", "ggd ijsselland", "omgevingsdienst ijsselland", "veiligheidsregio ijsselland",
      "samenwerkingsovereenkomst", "sok en up", "sok gebiedsgerichte", "concept-sok",
      "interbestuurlijke samenwerking", "bestuurlijk overhedenoverleg", "overhedenoverleg",
      "prioritair gebied", "regio zwolle", "regio deal", "bestuurlijke zeggenschap", "stemverhouding",
    ],
    docKeywords: [
      "regiovisie", "regionaal beleid", "begroting regio", "ontwerpbegroting",
      "samenwerkingsovereenkomst", "sok", "oplegger sok", "prioritair gebied",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) waakt voor uitholling van de gemeenteraad in regionale en interbestuurlijke samenwerkingsverbanden en eist duidelijke lokale zeggenschap, stemgewicht en democratische controle.",
    weight: 9,
  },
  {
    id: "h1_subsidie_activisme",
    hoofdstukNr: 1,
    standpuntNr: 11,
    stance: "negatief",
    keywords: ["activistische", "activisme", "diversiteitsbeleid", "ideologisch", "sdg", "sdg's", "ngo subsidie"],
    explanation: "Geen gemeentelijke subsidies aan activistische clubs of ideologisch sturende programma's.",
    weight: 8,
  },
  {
    id: "h1_verantwoordelijke_financien",
    hoofdstukNr: 1,
    standpuntNr: 12,
    stance: "genuanceerd",
    keywords: [
      "programmabegroting", "voorjaarsnota", "najaarsnota", "kadernota", "jaarrekening",
      "jaarstukken", "controleprotocol", "meerjarenbegroting", "gemeentefinanciën", "begrotingswijziging",
    ],
    docKeywords: ["begroting", "jaarrekening", "voorjaarsnota", "kadernota", "controleprotocol"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) hanteert strikte financiële discipline: belastinggeld van inwoners mag alleen doelmatig, transparant en zonder verspilling worden ingezet.",
    weight: 8,
  },
  {
    id: "h1_slanke_organisatie",
    hoofdstukNr: 1,
    standpuntNr: 13,
    stance: "genuanceerd",
    keywords: ["externe inhuur", "adviesbureaus", "ambtelijke organisatie", "formatie-uitbreiding", "overhead"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wil een slanke, betaalbare gemeentelijke organisatie zonder onnodige bestuurslagen of dure externe inhuur.",
    weight: 8,
  },

  // HOOFDSTUK 2: Veiligheid & Handhaving
  {
    id: "h2_zichtbare_handhaving",
    hoofdstukNr: 2,
    standpuntNr: 1,
    stance: "positief",
    keywords: [
      "handhaving", "boa", "politie", "stationsgebied", "toezicht en handhaving",
      "veiligheid op straat", "veiligheidsregio", "brandweer", "wijkagent", "integraal veiligheidsplan",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt meer zichtbare handhaving en toezicht op straat, zoals rondom het station en in de dorpscentra.",
    weight: 9,
  },
  {
    id: "h2_overlast",
    hoofdstukNr: 2,
    standpuntNr: 2,
    stance: "positief",
    keywords: [
      "overlast", "jeugdoverlast", "vuurwerkoverlast", "hangjongeren", "bedelgedrag",
      "veiligheidsplan", "openbare orde", "vrouwenveiligheid", "straatintimidatie",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) staat voor een daadkrachtige aanpak van overlast, straatintimidatie en verloedering met snelle opvolging.",
    weight: 8,
  },
  {
    id: "h2_cameratoezicht",
    hoofdstukNr: 2,
    standpuntNr: 3,
    stance: "positief",
    keywords: ["cameratoezicht", "bewakingscamera", "videotoezicht", "camera's in de openbare ruimte"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt gericht, tijdelijk cameratoezicht op aantoonbare overlastlocaties met duidelijke privacywaarborgen.",
    weight: 10,
  },
  {
    id: "h2_preventief_fouilleren",
    hoofdstukNr: 2,
    standpuntNr: 4,
    stance: "positief",
    keywords: ["preventief fouilleren", "veiligheidsrisicogebied", "wapenbezit", "steekwapens"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt de inzet van preventief fouilleren op locaties waar ernstige veiligheidsrisico's of wapenincidenten spelen.",
    weight: 10,
  },
  {
    id: "h2_drugscriminaliteit",
    hoofdstukNr: 2,
    standpuntNr: 11,
    stance: "positief",
    keywords: ["drugscriminaliteit", "drugshandel", "drugslab", "hennepkwekerij", "damoclesbeleid", "ondermijning", "opiumwet"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt een keiharde aanpak van drugscriminaliteit en ondermijning in wijken en het buitengebied.",
    weight: 10,
  },
  {
    id: "h2_gevaarlijke_stoffen",
    hoofdstukNr: 2,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["gevaarlijke stoffen", "stoffenroutes", "transport gevaarlijke stoffen", "externe veiligheid", "veiligheidsroute"],
    explanation: "Aanpassen van transportroutes voor gevaarlijke stoffen om woonwijken en kwetsbare dorpskernen maximaal te ontzien.",
    weight: 9,
  },

  // HOOFDSTUK 3: Asiel, Migratie & Integratie
  {
    id: "h3_geen_azc",
    hoofdstukNr: 3,
    standpuntNr: 1,
    stance: "negatief",
    keywords: ["azc", "asielopvang", "asielzoekerscentrum", "noodopvang", "crisisnoodopvang", "opvanglocatie", "vluchtelingenopvang"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) verzet zich tegen nieuwe AZC's of noodopvanglocaties in Steenwijkerland om rust en draagkracht te behouden.",
    weight: 12,
  },
  {
    id: "h3_sluiting_broekslagen",
    hoofdstukNr: 3,
    standpuntNr: 2,
    stance: "negatief",
    keywords: ["broekslagen", "groot verlaat", "tijdelijke opvang broekslagen", "verlenging opvang"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wil definitieve sluiting van de opvang aan de Broekslagen en geen stilzwijgende verlengingen.",
    weight: 12,
  },
  {
    id: "h3_geen_dwang_spreidingswet",
    hoofdstukNr: 3,
    standpuntNr: 3,
    stance: "negatief",
    keywords: ["spreidingswet", "dwangwet", "asielquotum", "verplichte opvang", "taakstelling asiel"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) weigert medewerking aan de Haagse dwang van de Spreidingswet.",
    weight: 12,
  },
  {
    id: "h3_overlast_asielzoekers",
    hoofdstukNr: 3,
    standpuntNr: 4,
    stance: "negatief",
    keywords: ["overlast asielzoekers", "overlast door asielzoekers", "veilige landers", "overlast azc", "coa overlast"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) eist een keiharde aanpak van overlast rondom asielopvang en directe overplaatsing van overlastgevers.",
    weight: 12,
  },

  // HOOFDSTUK 4: Identiteit, Cultuur & Erfgoed
  {
    id: "h4_evenementen_tradities",
    hoofdstukNr: 4,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["evenementenbeleid", "evenement", "evenementen", "dorpsfeest", "corso", "bloemencorso", "tradities", "gondelvaart"],
    explanation: "Ruim baan voor traditionele evenementen en dorpsfeesten; bureaucratische vergunningseisen moeten omlaag.",
    weight: 8,
  },
  {
    id: "h4_lokale_omroep",
    hoofdstukNr: 4,
    standpuntNr: 2,
    stance: "positief",
    keywords: ["lokale omroep", "publieke omroep", "rtv sl", "media aanwijzing", "lokale media", "zendgemachtigde"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) stimuleert een lokale omroep met een sterke binding met Steenwijkerland en transparante verslaggeving van raadsbesluiten.",
    weight: 8,
  },
  {
    id: "h4_erfgoed_monumenten",
    hoofdstukNr: 4,
    standpuntNr: 4,
    stance: "positief",
    keywords: [
      "erfgoed", "erfgoedbeleid", "monument", "monumenten", "rijksmonument", "gemeentelijk monument",
      "historische kern", "historisch erfgoed", "molen", "giethoornse brug", "beweegbare brug",
      "dwarsgracht bruggen", "cultuurhistorie",
    ],
    explanation: "Behoud en herstel van beeldbepalend lokaal erfgoed, zoals historische vaarwegen, monumenten en karakteristieke bruggen.",
    weight: 9,
  },
  {
    id: "h4_ns_station_steenwijk",
    hoofdstukNr: 4,
    standpuntNr: 13,
    stance: "positief",
    keywords: ["ns station steenwijk", "ns-station steenwijk", "station steenwijk", "stationsgebouw steenwijk", "stationsgebied steenwijk"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wil herstel en kwaliteitsverbetering van NS-station Steenwijk met behoud van herkenbare architectuur en voorzieningen.",
    weight: 10,
  },
  {
    id: "h4_openbare_kunst",
    hoofdstukNr: 4,
    standpuntNr: 15,
    stance: "negatief",
    keywords: ["commissie beeldende kunst", "beeldende kunst", "kunstcommissie", "openbare kunst"],
    explanation: "Kritisch op elitaire kunstcommissies en subsidies; openbare kunst moet geworteld zijn in de lokale geschiedenis van Steenwijkerland.",
    weight: 9,
  },
  {
    id: "h4_subsidies_waarde",
    hoofdstukNr: 4,
    standpuntNr: 19,
    stance: "genuanceerd",
    keywords: ["subsidieverordening", "subsidiebeleid", "subsidieaanvraag", "cultuursubsidie"],
    explanation: "Elke gemeentelijke subsidie moet een aantoonbare en directe meerwaarde hebben voor onze eigen inwoners en dorpen.",
    weight: 7,
  },
  {
    id: "h4_bibliotheek",
    hoofdstukNr: 4,
    standpuntNr: 20,
    stance: "positief",
    keywords: ["bibliotheek", "bibliotheken", "leesbevordering"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt een toegankelijke bibliotheek voor taalvaardigheid, lezen en ontmoeting in de kernen.",
    weight: 9,
  },

  // HOOFDSTUK 5: Wonen, Bouwen & Ruimtelijke Ontwikkeling
  {
    id: "h5_voorrang_inwoners",
    hoofdstukNr: 5,
    standpuntNr: 1,
    stance: "positief",
    keywords: [
      "volkshuisvesting", "volkshuisvestingsprogramma", "woningtoewijzing", "sociale huur",
      "lokale binding", "woonvisie", "woondeal", "woonagenda", "jongerenhuisvesting",
    ],
    explanation: "Inwoners met binding aan Steenwijkerland moeten voorrang krijgen bij toewijzing van woningen. Onze eigen jeugd eerst.",
    weight: 10,
  },
  {
    id: "h5_geen_voorrang_statushouders",
    hoofdstukNr: 5,
    standpuntNr: 2,
    stance: "negatief",
    keywords: [
      "urgentie statushouders", "statushouders huisvesting", "voorrangspositie statushouders",
      "statushouders", "taakstelling statushouders", "aandachtsgroepen statushouders",
    ],
    docKeywords: ["statushouders", "vergunninghouders"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) verwerpt automatische voorrang voor statushouders zolang eigen inwoners jarenlang op een wachtlijst staan.",
    weight: 9,
  },
  {
    id: "h5_betaalbare_koopwoningen",
    hoofdstukNr: 5,
    standpuntNr: 3,
    stance: "positief",
    keywords: [
      "starterswoningen", "betaalbare koopwoningen", "starters", "jongerenhuisvesting", "seniorenwoningen",
      "bouwen voor starters", "koopwoningen", "woningbouwproject", "starterslening", "startersleningen",
      "goedkope koop", "betaalbaar segment", "middeninkomens", "volkshuisvestingsprogramma", "volkshuisvesting",
    ],
    docKeywords: ["starters", "starterslening", "betaalbare koop", "middeninkomens", "koopwoningen"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) stimuleert actieve bouw van betaalbare koopwoningen voor starters en gezinnen in Steenwijkerland.",
    weight: 9,
  },
  {
    id: "h5_gezonde_huurmarkt",
    hoofdstukNr: 5,
    standpuntNr: 4,
    stance: "positief",
    keywords: [
      "middenhuur", "vrije huur", "sociale huurwoningen", "woningcorporaties", "wetland wonen", "woonconcept",
      "prestatieafspraken", "huurdersverenigingen", "volkshuisvestingsprogramma",
    ],
    docKeywords: ["middenhuur", "sociale huur", "prestatieafspraken"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wil een gezonde en evenwichtige huurmarkt met ruimte voor middenhuur en particuliere initiatieven.",
    weight: 8,
  },
  {
    id: "h5_transformatie_leegstand",
    hoofdstukNr: 5,
    standpuntNr: 5,
    stance: "positief",
    keywords: [
      "leegstaand vastgoed", "leegstand", "vab", "vrijkomende agrarische bebouwing",
      "herbestemming woningen", "transformatie naar woningen", "leegstaande gebouwen", "inbreiding",
    ],
    docKeywords: ["leegstaand vastgoed", "vrijkomende agrarische bebouwing", "vab"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) stimuleert de transformatie van leegstaande gebouwen en vrijkomende agrarische opstallen naar woningen voor inwoners.",
    weight: 8,
  },
  {
    id: "h5_doorstroming_ouderen",
    hoofdstukNr: 5,
    standpuntNr: 6,
    stance: "positief",
    keywords: [
      "doorstroming", "nultredenwoningen", "geclusterd wonen", "seniorenwoningen", "ouderenwoningen",
      "hofjes", "knarrenhof", "levensloopbestendig", "zorggeschikte woningen", "woonzorgvisie",
    ],
    docKeywords: ["nultredenwoningen", "geclusterd wonen", "seniorenwoningen", "zorggeschikt"],
    explanation: "Door gericht te bouwen voor senioren (nultreden, hofjes) stimuleren we doorstroming zodat gezinswoningen vrijkomen.",
    weight: 9,
  },
  {
    id: "h5_hoogbouw_dorpskarakter",
    hoofdstukNr: 5,
    standpuntNr: 10,
    stance: "genuanceerd",
    keywords: [
      "hoogbouw", "gestapelde woonvormen", "gestapelde bouw", "woontorens", "kaders voor hoogbouw",
      "laagbouw", "dorpskarakter",
    ],
    docKeywords: ["hoogbouw", "gestapelde woonvormen", "kaders voor hoogbouw"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) waakt voor het landelijke dorpsprofiel en wijst onevenredige hoogbouw die het karakter aantast af.",
    weight: 8,
  },
  {
    id: "h5_cpo_en_deregulering",
    hoofdstukNr: 5,
    standpuntNr: 15,
    stance: "positief",
    keywords: [
      "cpo", "collectief particulier opdrachtgeverschap", "zelfbouw", "woningsplitsing", "premantelzorg",
      "mantelzorgwoning", "bouwregels vereenvoudigen",
    ],
    docKeywords: ["cpo", "collectief particulier", "woningsplitsing", "premantelzorg"],
    explanation: "Bouwen en splitsen moet veel makkelijker worden zonder verstikkende ambtelijke regels en met actieve steun voor CPO-zelfbouwers.",
    weight: 8,
  },
  {
    id: "h5_voorzieningen_en_wijken",
    hoofdstukNr: 5,
    standpuntNr: 16,
    stance: "positief",
    keywords: [
      "voorzieningenkernen", "basiskernen", "woonkernen", "fysiek volgt sociaal", "leefbare woonomgeving",
      "wijkvernieuwing",
    ],
    docKeywords: ["voorzieningenkernen", "basiskernen", "leefbare woonomgeving"],
    explanation: "Woningbouw moet hand in hand gaan met leefbaarheid, scholen, eerstelijnszorg en behoud van dorpsvoorzieningen.",
    weight: 7,
  },
  {
    id: "h5_bouwen_in_dorpen",
    hoofdstukNr: 5,
    standpuntNr: 15,
    stance: "positief",
    keywords: [
      "woonschepen", "bouwverordening", "kleine kernen", "dorpsidentiteit",
      "maatwerk in elke kern", "woningbouw in dorpen", "bouwen in dorpen",
      "bouwregels", "aanbouw", "dakkapel", "meergeneratiewonen",
    ],
    docKeywords: ["woonschepen", "bouwverordening", "woningbouw in dorpen", "uitwerking per kern", "bouwregels"],
    explanation: "Bouwen en ontwikkelen naar behoefte in álle kernen en dorpen met soepele ruimtelijke procedures en behoud van identiteit.",
    weight: 7,
  },
  {
    id: "h5_lokale_zeggenschap_ruimtelijk",
    hoofdstukNr: 5,
    standpuntNr: 17,
    stance: "genuanceerd",
    keywords: [
      "omgevingsvisie", "actualisatie omgevingsvisie", "ruimtelijke visie", "wrv",
      "wet regie op de volkshuisvesting", "rijkssturing", "woondeal",
    ],
    explanation: "Omgevingsvisie en woningbouw moeten dorpskarakter beschermen; lokale zeggenschap van de raad staat voorop boven Haagse dwang.",
    weight: 8,
  },

  // HOOFDSTUK 6: Infrastructuur & Mobiliteit
  {
    id: "h6_bereikbaarheid_randweg",
    hoofdstukNr: 6,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["randweg", "randweg blokzijl", "tracékeuze", "tracekeuze", "ontlastingsweg", "doorstroming", "verkeersveiligheid"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt een randweg bij Blokzijl om het historische stadje te ontlasten van zwaar doorgaand verkeer.",
    weight: 10,
  },
  {
    id: "h6_behoud_openbare_wegen",
    hoofdstukNr: 6,
    standpuntNr: 10,
    stance: "negatief",
    keywords: [
      "onttrekken aan het openbaar verkeer", "onttrekken aan openbaar verkeer",
      "onttrekken openbaar verkeer", "tussenbroekweg", "afsluiten weg", "wegonttrekking",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) is kritisch op het zomaar onttrekken of afsluiten van openbare wegen of vaarwegen ten nadele van bereikbaarheid van aanwonenden.",
    weight: 9,
  },
  {
    id: "h6_parkeerbeleid",
    hoofdstukNr: 6,
    standpuntNr: 3,
    stance: "negatief",
    keywords: ["parkeerregulering", "parkeertarieven", "betaald parkeren", "parkeerheffing", "verordening parkeerregulering", "parkeerbeleid"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) verzet zich tegen het uitbreiden van betaald parkeren en tariefsverhogingen; parkeren moet toegankelijk en betaalbaar blijven.",
    weight: 9,
  },
  {
    id: "h6_fietspaden_en_stations",
    hoofdstukNr: 6,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["fietsenstalling", "fietspad", "fietspaden", "snelfietsroute", "fietsverbinding"],
    explanation: "Verbetering van veilige fietsverbindingen en moderne voorzieningen bij stations zonder bureaucratische ballast.",
    weight: 8,
  },
  {
    id: "h6_autoluw_giethoorn",
    hoofdstukNr: 6,
    standpuntNr: 12,
    stance: "genuanceerd",
    keywords: ["autoluw", "binnenpad", "kerkweg", "giethoorn autoluw", "verkeer giethoorn"],
    explanation: "Genuanceerd standpunt: bescherming van de leefbaarheid in Giethoorn is nodig, mits bewoners, ondernemers en leveranciers ongehinderd toegang houden.",
    weight: 8,
  },

  // HOOFDSTUK 7: Economie, Ondernemerschap & Bedrijvigheid
  {
    id: "h7_lagere_lasten",
    hoofdstukNr: 7,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["ozb", "onroerendezaakbelasting", "lastenverlichting", "belastingverlaging", "belastingverordening", "belastingverordeningen"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) pleit voor lagere gemeentelijke belastingen (OZB) en blokkeert lastenverzwaringen voor inwoners en MKB.",
    weight: 9,
  },
  {
    id: "h7_geen_lastenverhoging",
    hoofdstukNr: 7,
    standpuntNr: 2,
    stance: "negatief",
    keywords: ["heffingen", "tariefsverhoging", "milieutoeslag", "legesverhoging", "bouwleges", "legesverordening"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) stemt tegen nieuwe heffingen en tegen verhoging van gemeentelijke leges en lasten.",
    weight: 8,
  },
  {
    id: "h7_winkels_en_ondernemers",
    hoofdstukNr: 7,
    standpuntNr: 3,
    stance: "positief",
    keywords: [
      "ondernemers", "bedrijvigheid", "minder regeldruk", "deregulering",
      "vergunningverlening versnellen", "bedrijveninvesteringszone", "biz", "winkeliers", "bedrijventerrein",
    ],
    explanation: "Schrappen van overbodige regels en kortere vergunningstrajecten voor lokale Steenwijkerlandse ondernemers.",
    weight: 8,
  },

  // HOOFDSTUK 8: Onderwijs, Zorg, Welzijn & Sport
  {
    id: "h8_zorg_zonder_bureaucratie",
    hoofdstukNr: 8,
    standpuntNr: 1,
    stance: "positief",
    keywords: [
      "wmo", "maatschappelijke ondersteuning", "verordening maatschappelijke ondersteuning",
      "schuldhulpverlening", "mantelzorg", "gecertificeerde instellingen", "sociaal domein",
      "thuiszorg", "ouderenzorg", "gezondheidszorg", "eerstelijnszorg",
    ],
    explanation: "Zorggeld moet direct naar de inwoner en hulpbehoevende gaan. Eenvoudige regels en geen ambtelijke drempels in de WMO.",
    weight: 8,
  },
  {
    id: "h8_jeugdzorg_regionaal",
    hoofdstukNr: 8,
    standpuntNr: 5,
    stance: "genuanceerd",
    keywords: ["jeugdhulp", "jeugdzorg", "huiselijk geweld", "regiovisie jeugdhulp", "unilocatie"],
    explanation: "Jeugdzorg moet kleinschalig en dicht bij het gezin blijven; kritisch op logge regionale structuren waarin Steenwijkerland te weinig te zeggen heeft.",
    weight: 8,
  },
  {
    id: "h8_jongeren_voorzieningen",
    hoofdstukNr: 8,
    standpuntNr: 4,
    stance: "positief",
    keywords: ["rekenkamerrapport leefbaarheid", "voorzieningenniveau onder jongeren", "jeugdvoorzieningen", "jongerenwerk"],
    explanation: "Behoud en verbetering van voorzieningen, ontmoetingsplekken en toekomstperspectief voor onze eigen jongeren in alle dorpen.",
    weight: 9,
  },
  {
    id: "h8_dorpssportverenigingen",
    hoofdstukNr: 8,
    standpuntNr: 11,
    stance: "positief",
    keywords: ["fc oldemarkt", "veldverlichting", "sport", "sportvereniging", "sportverenigingen", "sportaccommodatie", "sportpark", "subsidie veldverlichting"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt investeringen in dorpssportverenigingen en voorzieningen zoals veldverlichting voor FC Oldemarkt.",
    weight: 10,
  },

  // HOOFDSTUK 9: Milieu & Energie
  {
    id: "h9_klimaat_betaalbaar",
    hoofdstukNr: 9,
    standpuntNr: 1,
    stance: "genuanceerd",
    keywords: [
      "warmtetransitie", "aardgasvrij", "klimaatadaptatie", "klimaatbeleid",
      "co2-reductie", "energieneutraal", "transitievisie warmte",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) verzet zich tegen onbetaalbare klimaatmaatregelen en dwang; verduurzaming moet haalbaar, betaalbaar en vrijwillig blijven.",
    weight: 8,
  },
  {
    id: "h9_geen_windmolens",
    hoofdstukNr: 9,
    standpuntNr: 2,
    stance: "negatief",
    keywords: [
      "windenergie", "windmolen", "windmolens", "windturbines", "windpark", "locaties voor windenergie",
      "megawindturbines", "zoekgebied wind", "res zoekgebied",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) is faliekant TEGEN megawindturbines in Steenwijkerland. Geen horizonvervuiling, slagschaduw of aantasting van onze leefomgeving.",
    weight: 15,
  },
  {
    id: "h9_geen_zonnevelden_landbouw",
    hoofdstukNr: 9,
    standpuntNr: 2,
    stance: "negatief",
    keywords: ["zonnepark op landbouwgrond", "zonneweide weiland", "zonneveld agrarisch", "grootschalig zonnepark", "zonneveld"],
    explanation: "Geen vruchtbare landbouwgrond of natuur opofferen voor zonneparken.",
    weight: 12,
  },
  {
    id: "h9_zon_op_dak_carport",
    hoofdstukNr: 9,
    standpuntNr: 4,
    stance: "positief",
    keywords: ["zonnecarport", "zonnecarport vendelweg", "zon op dak", "zonnepanelen op dak", "industrieterrein zon"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt zonne-energie op carports, daken en industrieterreinen; zo blijft ons landschap en agrarische grond beschermd!",
    weight: 12,
  },
  {
    id: "h9_boeren_agrarische_sector",
    hoofdstukNr: 9,
    standpuntNr: 7,
    stance: "genuanceerd",
    keywords: [
      "stikstof", "stikstofbeleid", "stikstofreductie", "stikstofdepositie",
      "landbouw", "landbouwgrond", "landbouwgronden", "landbouwsector",
      "agrarisch", "agrarische", "agrarische sector", "agrariërs",
      "boeren", "boerenbedrijven", "melkveehouderij", "veehouderij",
      "natura 2000", "natura2000", "n2000", "veenweide", "veenweidegebied",
      "vitaal platteland", "prioritair gebied", "gebiedsgerichte aanpak",
      "extensivering", "herverkaveling", "ruilverkaveling", "kavelruil",
      "opkoopregeling", "onteigening", "afwaardering", "natuurherstel",
      "aanvalsplan grutto", "weidevogels", "natuurverbinding",
      "weerribben", "wieden", "weerribben-wieden", "natuurbeheer",
    ],
    docKeywords: [
      "prioritair gebied", "gebiedsgerichte aanpak", "agrarische sector",
      "vitaal platteland", "uitvoeringsprogramma noordwest", "natuurherstel",
      "stikstof", "boeren", "veenweide",
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) staat pal voor onze boeren en een sterke agrarische sector: geen gedwongen opkoop, afwaardering of onrealistische stikstofdwang, maar vrijwilligheid, innovatie en balans tussen natuur in Weerribben-Wieden en toekomstperspectief op het boerenerf.",
    weight: 11,
  },
  {
    id: "h9_afvalbeleid",
    hoofdstukNr: 9,
    standpuntNr: 9,
    stance: "genuanceerd",
    keywords: ["afvalstoffenheffing", "afvalbeleid", "diftar", "afvalinzameling", "rova", "restafval"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wil een praktisch, betaalbaar afvalbeleid zonder onredelijke tariefstijgingen of boetes voor inwoners.",
    weight: 9,
  },
  {
    id: "h9_dierenwelzijn",
    hoofdstukNr: 9,
    standpuntNr: 12,
    stance: "positief",
    keywords: ["dierenwelzijn", "dierenwelzijnsbeleid", "dierenambulance", "dierenasiel", "hondenbelasting"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) kiest voor eerlijk, nuchter dierenwelzijnsbeleid en steunt praktische hulp zoals de dierenambulance.",
    weight: 9,
  },

  // HOOFDSTUK 10: Nieuwe Technologie, Privacy & Vrijheid
  {
    id: "h10_keuzevrijheid_dienstverlening",
    hoofdstukNr: 10,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["digitaal loket", "fysiek loket", "contant betalen", "gemeenteloket", "dienstverleningsconcept"],
    explanation: "Moderne digitale dienstverlening is prima, maar het fysieke gemeenteloket en contant betalen moeten te allen tijde gegarandeerd blijven.",
    weight: 8,
  },
  {
    id: "h10_ai_algoritmes",
    hoofdstukNr: 10,
    standpuntNr: 4,
    stance: "genuanceerd",
    keywords: ["kunstmatige intelligentie", "artificiële intelligentie", "algoritme", "algoritmes", "algoritmeregister"],
    explanation: "Kunstmatige intelligentie mag de dienstverlening ondersteunen, maar transparantie, menselijke maat en democratische controle door de raad blijven leidend.",
    weight: 9,
  },
  {
    id: "h10_privacy_informatiebeveiliging",
    hoofdstukNr: 10,
    standpuntNr: 8,
    stance: "positief",
    keywords: ["informatiebeveiliging", "rekenkameronderzoek informatiebeveiliging", "privacy", "cybersecurity", "datalek", "persoonsgegevens", "ensia"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) eist strikte bescherming van burgerdata, privacy by design en scherpe informatiebeveiliging door de gemeente.",
    weight: 10,
  },
];

/**
 * Match standpoints for a given topic based on its title, description, category, document titles,
 * and optional extracted document texts (passed by scanner fallbacks).
 */
export function matchStandpuntenForTopic(
  topic: CouncilAgendaTopic,
  branding?: StandpuntBrandingContext,
  extraDocumentTexts?: Record<string, string>
): {
  matched: MatchedStandpunt[];
  summary: TopicStandpuntSummary;
} {
  const partyLabel = formatBrandingPartyLabel(branding);
  const titleText = (topic.title || "").toLowerCase();
  const descText = (topic.description || "").toLowerCase();
  const catText = (topic.category || "").toLowerCase();
  const docTitlesList = (topic.documents || []).map((d) => (d.title || "").toLowerCase());
  const docTitlesJoined = docTitlesList.join(" ");
  const extraBodyJoined = extraDocumentTexts
    ? Object.values(extraDocumentTexts).join(" ").toLowerCase()
    : "";
  const combinedText = `${titleText} ${descText} ${catText} ${docTitlesJoined}`;
  const fullContextText = extraBodyJoined ? `${combinedText} ${extraBodyJoined}` : combinedText;

  // Guard: purely procedural agenda items (Opening, Sluiting, Ingekomen stukken, Mededelingen)
  if (isProceduralAgendaItem(topic.title || "") && (!topic.documents || topic.documents.length === 0)) {
    return {
      matched: [],
      summary: {
        total: 0,
        positiefCount: 0,
        negatiefCount: 0,
        genuanceerdCount: 0,
        primaryStance: "neutraal",
        summaryText: "Geen direct partijstandpunt gekoppeld aan dit procedurele agendapunt.",
        keyArguments: [],
      },
    };
  }

  const scoredMatches: {
    rule: PolicyRule;
    score: number;
    matchedKeywords: string[];
    sourceDocs: string[];
  }[] = [];

  // STEP 1: Curated high-precision Policy Rules using exact Unicode word boundaries
  for (const rule of POLICY_RULES) {
    if (!passesStandpointDomainGuard(rule.hoofdstukNr, rule.standpuntNr, fullContextText)) {
      continue;
    }

    let score = 0;
    const matchedKeywords: string[] = [];
    const sourceDocs: string[] = [];
    let titleOrDescOrDocTitleHits = 0;
    let bodyOnlyDistinctHits = 0;

    // Check primary keywords in title & description
    for (const kw of rule.keywords) {
      if (hasExactPhrase(titleText, kw)) {
        score += (rule.weight || 10) * 3;
        titleOrDescOrDocTitleHits += 1;
        matchedKeywords.push(kw);
      } else if (hasExactPhrase(descText, kw)) {
        score += (rule.weight || 10) * 1.5;
        titleOrDescOrDocTitleHits += 1;
        matchedKeywords.push(kw);
      }
    }

    // Check document titles (and optional extracted document text)
    for (const doc of topic.documents || []) {
      const dTitle = (doc.title || "").toLowerCase();
      const dBody = (extraDocumentTexts?.[doc.title] || extraDocumentTexts?.[doc.id] || "").toLowerCase();
      let docMatched = false;

      for (const kw of rule.keywords) {
        if (hasExactPhrase(dTitle, kw)) {
          score += 8;
          titleOrDescOrDocTitleHits += 1;
          docMatched = true;
          if (!matchedKeywords.includes(kw)) matchedKeywords.push(kw);
        } else if (dBody && hasExactPhrase(dBody, kw)) {
          if (!matchedKeywords.includes(kw)) {
            matchedKeywords.push(kw);
            bodyOnlyDistinctHits += 1;
            score += 5;
          }
          docMatched = true;
        }
      }

      if (rule.docKeywords) {
        for (const dkw of rule.docKeywords) {
          if (hasExactPhrase(dTitle, dkw)) {
            score += 9;
            titleOrDescOrDocTitleHits += 1;
            docMatched = true;
            if (!matchedKeywords.includes(dkw)) matchedKeywords.push(dkw);
          }
        }
      }

      if (docMatched) {
        sourceDocs.push(doc.title);
      }
    }

    // Require either a title/description/doc-title match OR >= 2 distinct body-text hits
    const hasSufficientEvidence =
      titleOrDescOrDocTitleHits >= 1 || bodyOnlyDistinctHits >= 2;

    if (hasSufficientEvidence && score >= 14 && matchedKeywords.length > 0) {
      scoredMatches.push({
        rule,
        score: Math.min(100, Math.round(score)),
        matchedKeywords: Array.from(new Set(matchedKeywords)),
        sourceDocs: Array.from(new Set(sourceDocs)),
      });
    }
  }

  // STEP 2: Strict Dynamic Full-Program Standpoint Indexing across all 136 Standpoints
  // Uses exact word boundaries, comprehensive generic noise filtering, chapter domain guards,
  // and requires either >= 2 distinct meaningful title tokens OR 1 unambiguous compound domain term (>= 10 chars).
  if (!isProceduralAgendaItem(topic.title || "")) {
    for (const h of hoofdstukken) {
      for (const s of h.standpunten) {
        // Skip if already matched from curated rules
        const existingRule = scoredMatches.find(
          (m) => m.rule.hoofdstukNr === h.nr && m.rule.standpuntNr === s.nr && m.score >= 24
        );
        if (existingRule) continue;

        if (!passesStandpointDomainGuard(h.nr, s.nr, combinedText)) {
          continue;
        }

        const sTitleLower = s.titel.toLowerCase();
        const sBodyLower = s.standpunt.toLowerCase();

        const titleTokens = Array.from(
          new Set(
            sTitleLower
              .replace(/[^\p{L}\p{N}\s-]/gu, " ")
              .split(/\s+/)
              .map((w) => w.replace(/^-+|-+$/g, ""))
              .filter((w) => w.length >= 5 && !isGenericNoiseWord(w))
          )
        );

        if (titleTokens.length === 0) continue;

        let dynScore = 0;
        const dynMatchedKw: string[] = [];
        const dynSourceDocs: string[] = [];

        for (const token of titleTokens) {
          let tokenMatched = false;
          if (hasExactPhrase(titleText, token)) {
            dynScore += 20;
            tokenMatched = true;
          } else if (hasExactPhrase(descText, token)) {
            dynScore += 12;
            tokenMatched = true;
          }

          for (const doc of topic.documents || []) {
            const dTitle = (doc.title || "").toLowerCase();
            if (hasExactPhrase(dTitle, token)) {
              dynScore += 10;
              tokenMatched = true;
              if (!dynSourceDocs.includes(doc.title)) dynSourceDocs.push(doc.title);
            }
          }

          if (tokenMatched && !dynMatchedKw.includes(token)) {
            dynMatchedKw.push(token);
          }
        }

        // Precision threshold: require >= 2 distinct non-generic tokens OR 1 specific long compound domain term (>= 10 chars)
        const hasStrongSingleCompound =
          dynMatchedKw.length === 1 &&
          dynMatchedKw[0].length >= 10 &&
          !isGenericNoiseWord(dynMatchedKw[0]);
        const passesPrecisionGate = dynMatchedKw.length >= 2 || hasStrongSingleCompound;

        if (passesPrecisionGate && dynScore >= 24) {
          let dynamicStance: StandpuntStance = "positief";
          if (
            hasExactPhrase(sTitleLower, "geen") ||
            hasExactPhrase(sTitleLower, "stop") ||
            hasExactPhrase(sTitleLower, "stoppen") ||
            hasExactPhrase(sTitleLower, "afwijzen") ||
            hasExactPhrase(sTitleLower, "verzet") ||
            hasExactPhrase(sTitleLower, "tegen") ||
            sBodyLower.includes("wijst af") ||
            sBodyLower.includes("geen sprake") ||
            sBodyLower.includes("faliekant tegen") ||
            sBodyLower.includes("verzet zich")
          ) {
            dynamicStance = "negatief";
          } else if (
            hasExactPhrase(sTitleLower, "mits") ||
            hasExactPhrase(sTitleLower, "balans") ||
            hasExactPhrase(sTitleLower, "voorwaarde") ||
            hasExactPhrase(sTitleLower, "maatwerk") ||
            sBodyLower.includes("mits") ||
            sBodyLower.includes("in overleg")
          ) {
            dynamicStance = "genuanceerd";
          }

          const dynamicRule: PolicyRule = {
            id: `dyn_v2_h${h.nr}_s${s.nr}`,
            hoofdstukNr: h.nr,
            standpuntNr: s.nr,
            stance: dynamicStance,
            keywords: dynMatchedKw,
            explanation: `Onafhankelijk Steenwijkerland (OSL) beoordeelt dit voorstel op basis van Hoofdstuk ${h.nr} (${h.titel}) — ${s.titel}: "${s.standpunt.slice(0, 180)}${s.standpunt.length > 180 ? "..." : ""}"`,
            weight: 10,
          };

          scoredMatches.push({
            rule: dynamicRule,
            score: Math.min(92, Math.round(dynScore)),
            matchedKeywords: Array.from(new Set(dynMatchedKw)),
            sourceDocs: Array.from(new Set(dynSourceDocs)),
          });
        }
      }
    }
  }

  // STEP 3: Tight Cross-Cutting Intersections (exact word boundaries only, non-procedural topics only)
  if (!isProceduralAgendaItem(topic.title || "")) {
    // A. Financial Discipline / Budget check (Hoofdstuk 1.12)
    const isFinancialProposal =
      hasExactPhrase(titleText, "begroting") ||
      hasExactPhrase(titleText, "programmabegroting") ||
      hasExactPhrase(titleText, "kredietaanvraag") ||
      hasExactPhrase(titleText, "voorjaarsnota") ||
      hasExactPhrase(titleText, "najaarsnota") ||
      hasExactPhrase(titleText, "kadernota") ||
      hasExactPhrase(titleText, "jaarrekening") ||
      hasExactPhrase(titleText, "jaarstukken") ||
      hasExactPhrase(titleText, "belastingverordening") ||
      hasExactPhrase(titleText, "ozb") ||
      hasExactPhrase(titleText, "tarieven");

    if (isFinancialProposal) {
      scoredMatches.push({
        rule: {
          id: "cross_fin_discipline",
          hoofdstukNr: 1,
          standpuntNr: 12,
          stance: "genuanceerd",
          keywords: ["begroting", "jaarrekening", "kredietaanvraag", "tarieven"],
          explanation: "Onafhankelijk Steenwijkerland (OSL) hanteert strikte financiële discipline: belastinggeld van inwoners mag alleen doelmatig en zonder verspilling worden ingezet.",
        },
        score: 62,
        matchedKeywords: ["begroting"],
        sourceDocs: [],
      });
    }

    // B. Spatial Plan Consultation (Hoofdstuk 1.3) — only for actual spatial/zoning plans or explicit zienswijzen
    const isSpatialOrVisionProposal =
      hasExactPhrase(titleText, "omgevingsvisie") ||
      hasExactPhrase(titleText, "omgevingsplan") ||
      hasExactPhrase(titleText, "bestemmingsplan") ||
      hasExactPhrase(titleText, "zienswijze") ||
      hasExactPhrase(titleText, "zienswijzen") ||
      hasExactPhrase(titleText, "structuurvisie");

    if (isSpatialOrVisionProposal) {
      scoredMatches.push({
        rule: {
          id: "cross_dorpsparticipatie",
          hoofdstukNr: 1,
          standpuntNr: 3,
          stance: "positief",
          keywords: ["omgevingsvisie", "omgevingsplan", "bestemmingsplan", "zienswijzen"],
          explanation: "Onafhankelijk Steenwijkerland (OSL) eist dat omwonenden en de betrokken dorps- of wijkraden vroegtijdig en volwaardig worden betrokken bij ruimtelijke besluitvorming.",
        },
        score: 60,
        matchedKeywords: ["omgevingsplan", "zienswijzen"],
        sourceDocs: [],
      });
    }

    // C. Deregulation (Hoofdstuk 7.3) — only for actual local ordinances/bylaws/permits
    const isRegulatoryProposal =
      hasExactPhrase(titleText, "verordening") ||
      hasExactPhrase(titleText, "apv") ||
      hasExactPhrase(titleText, "beleidsregels") ||
      hasExactPhrase(titleText, "deregulering") ||
      hasExactPhrase(titleText, "legesverordening");

    if (isRegulatoryProposal) {
      scoredMatches.push({
        rule: {
          id: "cross_deregulering",
          hoofdstukNr: 7,
          standpuntNr: 3,
          stance: "positief",
          keywords: ["verordening", "beleidsregels", "deregulering", "legesverordening"],
          explanation: "Onafhankelijk Steenwijkerland (OSL) pleit voor minder regeldruk en het schrappen van overbodige bureaucratie voor inwoners en lokale ondernemers.",
        },
        score: 58,
        matchedKeywords: ["verordening"],
        sourceDocs: [],
      });
    }
  }

  // Deduplicate by chapter & standpoint nr, keeping highest score and merging sourceDocs/keywords
  const uniqueMatchesMap = new Map<string, (typeof scoredMatches)[0]>();
  for (const m of scoredMatches) {
    const key = `${m.rule.hoofdstukNr}-${m.rule.standpuntNr}`;
    const existing = uniqueMatchesMap.get(key);
    if (!existing) {
      uniqueMatchesMap.set(key, {
        ...m,
        matchedKeywords: [...m.matchedKeywords],
        sourceDocs: [...m.sourceDocs],
      });
    } else {
      const winner = m.score > existing.score ? m : existing;
      const mergedDocs = Array.from(new Set([...existing.sourceDocs, ...m.sourceDocs]));
      const mergedKws = Array.from(new Set([...existing.matchedKeywords, ...m.matchedKeywords]));
      uniqueMatchesMap.set(key, {
        ...winner,
        matchedKeywords: mergedKws,
        sourceDocs: mergedDocs,
      });
    }
  }

  // Sort descending by score
  const sorted = Array.from(uniqueMatchesMap.values()).sort((a, b) => b.score - a.score);

  // Map to MatchedStandpunt
  const matched: MatchedStandpunt[] = sorted.map((item) => {
    const chapter = hoofdstukken.find((h: Hoofdstuk) => h.nr === item.rule.hoofdstukNr);
    const standpoint = chapter?.standpunten.find((s: Standpunt) => s.nr === item.rule.standpuntNr);

    return {
      id: `${topic.id}_h${item.rule.hoofdstukNr}_s${item.rule.standpuntNr}`,
      hoofdstukNr: item.rule.hoofdstukNr,
      hoofdstukTitel: chapter ? chapter.titel : `Hoofdstuk ${item.rule.hoofdstukNr}`,
      standpuntNr: item.rule.standpuntNr,
      standpuntTitel: standpoint ? standpoint.titel : `Standpunt ${item.rule.standpuntNr}`,
      standpuntText: standpoint ? applyPartyBrandingToText(standpoint.standpunt, branding) : "",
      stance: item.rule.stance,
      explanation: applyPartyBrandingToText(item.rule.explanation, branding),
      relevanceScore: item.score,
      matchedKeywords: item.matchedKeywords,
      sourceDocumentTitles: item.sourceDocs.length > 0 ? item.sourceDocs : undefined,
    };
  });

  // Calculate summary counts
  const positiefCount = matched.filter((m) => m.stance === "positief").length;
  const negatiefCount = matched.filter((m) => m.stance === "negatief").length;
  const genuanceerdCount = matched.filter((m) => m.stance === "genuanceerd").length;
  const total = matched.length;

  let primaryStance: "positief" | "negatief" | "gemengd" | "neutraal" = "neutraal";
  let summaryText = "Geen direct partijstandpunt gekoppeld aan dit agendapunt.";

  if (total > 0) {
    if (negatiefCount > 0 && positiefCount === 0) {
      primaryStance = "negatief";
      summaryText = `${partyLabel} staat KRITISCH / NEGATIEF t.a.v. dit onderwerp (${negatiefCount} ${negatiefCount === 1 ? "standpunt" : "standpunten"}).`;
    } else if (positiefCount > 0 && negatiefCount === 0) {
      primaryStance = "positief";
      summaryText = `${partyLabel} staat POSITIEF / VOOR t.a.v. dit onderwerp (${positiefCount} ${positiefCount === 1 ? "standpunt" : "standpunten"}).`;
    } else if (positiefCount > 0 && negatiefCount > 0) {
      primaryStance = "gemengd";
      summaryText = `Gemengde stellingname: ${positiefCount} positief, ${negatiefCount} kritisch/negatief.`;
    } else {
      primaryStance = "positief";
      summaryText = `Genuanceerd fractiestandpunt met specifieke lokale randvoorwaarden.`;
    }
  }

  const summary: TopicStandpuntSummary = {
    total,
    positiefCount,
    negatiefCount,
    genuanceerdCount,
    primaryStance,
    summaryText,
    keyArguments: matched.map((m) => m.explanation),
  };

  return { matched, summary };
}

/**
 * Match standpoints specifically relevant for a single document within a topic.
 * Uses exact Unicode word boundaries and filters out generic noise words.
 */
export function matchStandpuntenForDocument(
  doc: CouncilDocument,
  topicMatchedStandpunten: MatchedStandpunt[] = []
): DocumentMatchedStandpunt[] {
  const dTitle = (doc.title || "").toLowerCase();
  const results: DocumentMatchedStandpunt[] = [];

  for (const ms of topicMatchedStandpunten) {
    const isDocSource =
      Array.isArray(ms.sourceDocumentTitles) && ms.sourceDocumentTitles.includes(doc.title);

    const hasExactNonNoiseKeyword = (ms.matchedKeywords || []).some(
      (kw) => !isGenericNoiseWord(kw) && hasExactPhrase(dTitle, kw)
    );

    if (isDocSource || (hasExactNonNoiseKeyword && passesStandpointDomainGuard(ms.hoofdstukNr, ms.standpuntNr, dTitle))) {
      results.push({
        hoofdstukNr: ms.hoofdstukNr,
        standpuntNr: ms.standpuntNr,
        standpuntTitel: ms.standpuntTitel,
        stance: ms.stance,
        matchedReason: ms.explanation,
        citedPassage: ms.citedPassage,
      });
    }
  }

  return results;
}

export function getOtherPartyStanceLabel(stance: OtherPartyStanceType): string {
  switch (stance) {
    case "positief":
      return "Positief / Voor";
    case "negatief":
      return "Kritisch / Tegen";
    case "genuanceerd":
      return "Genuanceerd / Voorwaardelijk";
    case "geen_standpunt":
    default:
      return "Geen specifiek standpunt in programma";
  }
}

function refinePartyStanceForContext(
  party: OtherPartyManifesto,
  passage: PartyManifestoPassage,
  contextText: string
): { stance: Exclude<OtherPartyStanceType, "geen_standpunt">; explanation: string } {
  const lower = contextText.toLowerCase();
  const partyId = party.partyId;
  const partyDisplay = party.partyName || partyId;
  let stance: Exclude<OtherPartyStanceType, "geen_standpunt"> = passage.defaultStance;
  let explanation = passage.stanceSummary;

  if (
    hasExactPhrase(lower, "windenergie") ||
    hasExactPhrase(lower, "windmolen") ||
    hasExactPhrase(lower, "windmolens") ||
    hasExactPhrase(lower, "windturbine") ||
    hasExactPhrase(lower, "windturbines")
  ) {
    if (partyId === "STEM" || partyId === "CPB" || partyId === "VVD") {
      stance = "negatief";
      explanation = `${passage.stanceSummary} Ten aanzien van windturbines of grootschalige aantasting van het open landschap staat ${partyDisplay} kritisch/afwijzend en verwijst naar zon op daken en parkeerterreinen.`;
    } else if (partyId === "BGL" || partyId === "CDA") {
      stance = "genuanceerd";
      explanation = `${passage.stanceSummary} Bij grootschalige opwekking stelt ${partyDisplay} lokaal draagvlak en landschapsbescherming als harde randvoorwaarde.`;
    } else if (partyId === "D66" || partyId === "PRO" || partyId === "GL") {
      stance = "positief";
      explanation = `${passage.stanceSummary} ${partyDisplay} steunt het aanwijzen van locaties voor duurzame energieopwekking met lokaal eigendom.`;
    }
  } else if (hasExactPhrase(lower, "zonnecarport") || hasExactPhrase(lower, "zon op dak")) {
    stance = "positief";
    explanation = `${passage.stanceSummary} Het benutten van parkeerterreinen (zonnecarports) en bedrijfsdaken voor zonne-energie sluit direct aan bij het verkiezingsprogramma.`;
  } else if (
    hasExactPhrase(lower, "biz") ||
    hasExactPhrase(lower, "bedrijveninvesteringszone") ||
    hasExactPhrase(lower, "vestingstad")
  ) {
    if (partyId === "BGL" || partyId === "VVD" || partyId === "CDA" || partyId === "D66" || partyId === "CPB") {
      stance = "positief";
    } else {
      stance = "genuanceerd";
    }
  } else if (hasExactPhrase(lower, "randweg") && hasExactPhrase(lower, "blokzijl")) {
    if (partyId === "VVD" || partyId === "BGL" || partyId === "CDA" || partyId === "CPB") {
      stance = "positief";
    } else if (partyId === "D66" || partyId === "PRO" || partyId === "GL") {
      stance = "genuanceerd";
      explanation = `${passage.stanceSummary} Ten aanzien van nieuwe weginfrastructuur weegt ${partyDisplay} natuur-, landschaps- en duurzaamheidsaspecten zwaar mee.`;
    }
  } else if (
    hasExactPhrase(lower, "parkeerregulering") ||
    hasExactPhrase(lower, "parkeertarieven") ||
    hasExactPhrase(lower, "betaald parkeren")
  ) {
    if (partyId === "VVD" || partyId === "CPB" || partyId === "STEM") {
      stance = "negatief";
      explanation = `${passage.stanceSummary} Verhoging van parkeerlasten of het bemoeilijken van autobereikbaarheid botst met het verkiezingsprogramma.`;
    }
  } else if (
    hasExactPhrase(lower, "gemeenschappelijke regeling") ||
    hasExactPhrase(lower, "ontwerpbegroting") ||
    hasExactPhrase(lower, "jaarrekening")
  ) {
    if (partyId === "STEM" || partyId === "VVD" || partyId === "BGL" || partyId === "CDA" || partyId === "CPB") {
      stance = "genuanceerd";
    }
  }

  return { stance, explanation };
}

/**
 * Match how configured other council parties likely view a topic based strictly on their configured manifestos.
 * Always returns every configured party; if a party's manifesto has no concrete match, explicitly marks it as "geen_standpunt".
 */
export function matchOtherPartiesForTopic(
  topic: CouncilAgendaTopic,
  manifestos: OtherPartyManifesto[] = OTHER_PARTIES_MANIFESTOS
): OtherPartyStanceItem[] {
  if (!Array.isArray(manifestos) || manifestos.length === 0) return [];

  if (isProceduralAgendaItem(topic.title || "") && (!topic.documents || topic.documents.length === 0)) {
    return manifestos.map((party) => ({
      partyId: party.partyId,
      partyName: party.partyName,
      partyFullName: party.partyFullName,
      stance: "geen_standpunt",
      stanceLabel: getOtherPartyStanceLabel("geen_standpunt"),
      explanation: `Het verkiezingsprogramma van ${party.partyName} bevat geen specifiek standpunt over dit procedurele agendapunt.`,
      verbatimQuote: undefined,
      chapterOrSection: party.programTitle,
      programPdfUrl: party.programPdfUrl,
    }));
  }

  const titleText = (topic.title || "").toLowerCase();
  const descText = (topic.description || "").toLowerCase();
  const docTitles = (topic.documents || []).map((d) => (d.title || "").toLowerCase()).join(" ");
  const combinedText = `${titleText} ${descText} ${docTitles}`;

  return manifestos.map((party) => {
    let bestPassage: PartyManifestoPassage | null = null;
    let bestScore = 0;

    for (const passage of party.passages || []) {
      let score = 0;
      for (const kw of passage.keywords || []) {
        const kwLower = String(kw || "").trim().toLowerCase();
        if (!kwLower) continue;
        if (hasExactPhrase(titleText, kwLower)) {
          score += 20;
        } else if (hasExactPhrase(docTitles, kwLower)) {
          score += 12;
        } else if (hasExactPhrase(descText, kwLower)) {
          score += 8;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestPassage = passage;
      }
    }

    if (bestPassage && bestScore >= 12) {
      const { stance, explanation } = refinePartyStanceForContext(party, bestPassage, combinedText);
      return {
        partyId: party.partyId,
        partyName: party.partyName,
        partyFullName: party.partyFullName,
        stance,
        stanceLabel: getOtherPartyStanceLabel(stance),
        explanation,
        verbatimQuote: bestPassage.verbatimQuote,
        chapterOrSection: `${party.programTitle}${bestPassage.chapterOrSection ? ` — ${bestPassage.chapterOrSection}` : ""}`,
        programPdfUrl: party.programPdfUrl,
      };
    }

    return {
      partyId: party.partyId,
      partyName: party.partyName,
      partyFullName: party.partyFullName,
      stance: "geen_standpunt",
      stanceLabel: getOtherPartyStanceLabel("geen_standpunt"),
      explanation: `Het verkiezingsprogramma van ${party.partyName} bevat geen specifiek standpunt of directe passage over dit specifieke onderwerp.`,
      verbatimQuote: undefined,
      chapterOrSection: party.programTitle,
      programPdfUrl: party.programPdfUrl,
    };
  });
}

/**
 * Match how configured other council parties approach a specific document within a topic.
 * Always returns every configured party; explicitly states when a party's manifesto says nothing specific about this document.
 * Non-main documents (amendments, inspraak, bijlagen) require a direct keyword match in the document title
 * and do NOT blindly inherit unrelated topic-level fallback scores.
 */
export function matchOtherPartiesForDocument(
  doc: CouncilDocument,
  topic: CouncilAgendaTopic,
  manifestos: OtherPartyManifesto[] = OTHER_PARTIES_MANIFESTOS
): OtherPartyStanceItem[] {
  if (!Array.isArray(manifestos) || manifestos.length === 0) return [];

  const docTitleText = (doc.title || "").toLowerCase();
  const topicTitleText = (topic.title || "").toLowerCase();
  const isMainProposalDoc =
    hasExactPhrase(docTitleText, "raadsvoorstel") ||
    hasExactPhrase(docTitleText, "raadsbesluit") ||
    hasExactPhrase(docTitleText, "adviesnota") ||
    hasExactPhrase(docTitleText, "verordening") ||
    hasExactPhrase(docTitleText, "begroting") ||
    hasExactPhrase(docTitleText, "omgevingsplan") ||
    hasExactPhrase(docTitleText, "bestemmingsplan") ||
    /\b\d{4}_raad_\d+\b/i.test(docTitleText);

  const combinedDocContext = isMainProposalDoc ? `${docTitleText} ${topicTitleText}` : docTitleText;

  return manifestos.map((party) => {
    let bestPassage: PartyManifestoPassage | null = null;
    let bestScore = 0;

    for (const passage of party.passages || []) {
      let score = 0;
      for (const kw of passage.keywords || []) {
        const kwLower = String(kw || "").trim().toLowerCase();
        if (!kwLower) continue;
        if (hasExactPhrase(docTitleText, kwLower)) {
          score += 22;
        } else if (isMainProposalDoc && hasExactPhrase(topicTitleText, kwLower)) {
          score += 14;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestPassage = passage;
      }
    }

    const minThreshold = isMainProposalDoc ? 14 : 20;
    if (bestPassage && bestScore >= minThreshold) {
      const { stance, explanation } = refinePartyStanceForContext(party, bestPassage, combinedDocContext);
      return {
        partyId: party.partyId,
        partyName: party.partyName,
        partyFullName: party.partyFullName,
        stance,
        stanceLabel: getOtherPartyStanceLabel(stance),
        explanation: `Ten aanzien van stuk '${doc.title}': ${explanation}`,
        verbatimQuote: bestPassage.verbatimQuote,
        chapterOrSection: `${party.programTitle}${bestPassage.chapterOrSection ? ` — ${bestPassage.chapterOrSection}` : ""}`,
        programPdfUrl: party.programPdfUrl,
      };
    }

    return {
      partyId: party.partyId,
      partyName: party.partyName,
      partyFullName: party.partyFullName,
      stance: "geen_standpunt",
      stanceLabel: getOtherPartyStanceLabel("geen_standpunt"),
      explanation: `Het verkiezingsprogramma van ${party.partyName} zegt niets specifieks over dit vergaderstuk ('${doc.title}').`,
      verbatimQuote: undefined,
      chapterOrSection: party.programTitle,
      programPdfUrl: party.programPdfUrl,
    };
  });
}

/**
 * Build strictly grounded controlling questions to other factions based on their configured manifestos.
 * ZERO-HALLUCINATION RULE: Only generates a question for a faction if a concrete passage in its manifesto matches the topic.
 */
export function buildFactionControlQuestionsForTopic(
  topic: CouncilAgendaTopic,
  manifestos: OtherPartyManifesto[] = OTHER_PARTIES_MANIFESTOS
): FactionControlQuestion[] {
  if (!Array.isArray(manifestos) || manifestos.length === 0) return [];
  if (isProceduralAgendaItem(topic.title || "") && (!topic.documents || topic.documents.length === 0)) {
    return [];
  }

  const titleText = (topic.title || "").toLowerCase();
  const descText = (topic.description || "").toLowerCase();
  const docTitles = (topic.documents || []).map((d) => (d.title || "").toLowerCase()).join(" ");
  const questions: FactionControlQuestion[] = [];

  for (const party of manifestos) {
    let bestPassage: PartyManifestoPassage | null = null;
    let bestScore = 0;

    for (const passage of party.passages || []) {
      let score = 0;
      for (const kw of passage.keywords || []) {
        const kwLower = String(kw || "").trim().toLowerCase();
        if (!kwLower) continue;
        if (hasExactPhrase(titleText, kwLower)) {
          score += 20;
        } else if (hasExactPhrase(docTitles, kwLower)) {
          score += 12;
        } else if (hasExactPhrase(descText, kwLower)) {
          score += 8;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestPassage = passage;
      }
    }

    if (bestPassage && bestScore >= 12 && bestPassage.controlQuestionTemplate) {
      questions.push({
        id: `fq_${topic.id}_${party.partyId}`,
        partyId: party.partyId,
        partyName: party.partyName,
        question: bestPassage.controlQuestionTemplate,
        programBasisQuote: bestPassage.verbatimQuote,
        programChapter: `${party.programTitle}${bestPassage.chapterOrSection ? ` (${bestPassage.chapterOrSection})` : ""}`,
        programPdfUrl: party.programPdfUrl,
      });
    }
  }

  return questions;
}

/**
 * Detect whether a persisted non-manual standpoint match originates from the old noisy substring/dynamic matcher
 * or violates hard chapter-domain anchor guards. Never flags manual user edits or valid non-noisy matches.
 */
function isLegacyOrNoisyStandpunt(m: MatchedStandpunt, topicContextText: string): boolean {
  if (m.manuallyAdjusted) return false;
  if (m.adjustedBy && /gemini/i.test(m.adjustedBy)) {
    // Keep verified AI scans unless they clearly violate a hard domain guard
    return !passesStandpointDomainGuard(m.hoofdstukNr, m.standpuntNr, topicContextText);
  }
  if (typeof m.id === "string" && /^dyn_h\d+_s\d+/.test(m.id)) {
    return true;
  }
  if (typeof m.explanation === "string" && m.explanation.includes("toetst dit raadsvoorstel aan Hoofdstuk")) {
    return true;
  }
  if (!passesStandpointDomainGuard(m.hoofdstukNr, m.standpuntNr, topicContextText)) {
    return true;
  }
  const kws = Array.isArray(m.matchedKeywords) ? m.matchedKeywords : [];
  if (kws.length > 0 && kws.every((kw) => isGenericNoiseWord(kw))) {
    return true;
  }
  return false;
}

function hasLegacyNoisyStandpunten(topic: CouncilAgendaTopic): boolean {
  const titleText = (topic.title || "").toLowerCase();
  const descText = (topic.description || "").toLowerCase();
  const docTitles = (topic.documents || []).map((d) => (d.title || "").toLowerCase()).join(" ");
  const topicContextText = `${titleText} ${descText} ${docTitles}`;

  const matched = Array.isArray(topic.matchedStandpunten) ? topic.matchedStandpunten : [];
  if (matched.some((m) => isLegacyOrNoisyStandpunt(m, topicContextText))) {
    return true;
  }

  // Also detect bogus document-level standpoints that fail hard domain guards
  for (const doc of topic.documents || []) {
    const docMatches = Array.isArray(doc.matchedStandpunten) ? doc.matchedStandpunten : [];
    for (const dsp of docMatches) {
      if (!passesStandpointDomainGuard(dsp.hoofdstukNr, dsp.standpuntNr, topicContextText)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Rebrand any auto-generated standpunten or summary texts that still carry legacy OSL branding on a non-OSL deployment.
 * Preserves manual user adjustments untouched.
 */
function rebrandExistingStandpuntenIfNeeded(
  topic: CouncilAgendaTopic,
  branding?: StandpuntBrandingContext
): { matchedStandpunten: MatchedStandpunt[]; standpuntSummary?: TopicStandpuntSummary; changed: boolean } {
  const existingMatched = Array.isArray(topic.matchedStandpunten) ? topic.matchedStandpunten : [];
  if (isOslBranding(branding)) {
    return { matchedStandpunten: existingMatched, standpuntSummary: topic.standpuntSummary, changed: false };
  }

  let changed = false;
  const rebrandedMatched = existingMatched.map((m) => {
    if (m.manuallyAdjusted) return m;
    const nextExplanation = applyPartyBrandingToText(m.explanation || "", branding);
    const nextStandpuntText = applyPartyBrandingToText(m.standpuntText || "", branding);
    if (nextExplanation !== m.explanation || nextStandpuntText !== m.standpuntText) {
      changed = true;
      return {
        ...m,
        explanation: nextExplanation,
        standpuntText: nextStandpuntText,
      };
    }
    return m;
  });

  let nextSummary = topic.standpuntSummary;
  if (nextSummary) {
    const nextSummaryText = applyPartyBrandingToText(nextSummary.summaryText || "", branding);
    const nextKeyArgs = Array.isArray(nextSummary.keyArguments)
      ? nextSummary.keyArguments.map((arg) => applyPartyBrandingToText(arg, branding))
      : undefined;
    const keyArgsChanged =
      Boolean(nextKeyArgs) &&
      JSON.stringify(nextKeyArgs) !== JSON.stringify(nextSummary.keyArguments);
    if (nextSummaryText !== nextSummary.summaryText || keyArgsChanged) {
      changed = true;
      nextSummary = {
        ...nextSummary,
        summaryText: nextSummaryText,
        ...(nextKeyArgs ? { keyArguments: nextKeyArgs } : {}),
      };
    }
  }

  return { matchedStandpunten: rebrandedMatched, standpuntSummary: nextSummary, changed };
}

/**
 * Enrich a topic with standpoints matching on both topic and document level,
 * respecting the active party branding and dynamically configured other-party manifestos.
 */
export function enrichTopicWithStandpunten(
  topic: CouncilAgendaTopic,
  options?: StandpuntEnrichOptions
): CouncilAgendaTopic {
  const branding = options?.branding;
  const activeManifestos = options?.otherPartiesManifestos ?? OTHER_PARTIES_MANIFESTOS;
  const forceOtherParties = Boolean(options?.forceRefreshOtherParties);
  const forceStandpunten = Boolean(options?.forceRefreshStandpunten) || hasLegacyNoisyStandpunten(topic);
  const partyLabel = formatBrandingPartyLabel(branding);

  const hasMatchingOtherParties =
    !forceOtherParties && samePartyIds(topic.otherPartiesStances, activeManifestos);
  const allDocsHaveMatchingOtherParties =
    !forceOtherParties &&
    (topic.documents || []).every((d) => samePartyIds(d.otherPartiesStances, activeManifestos));

  // Fast-path: If topic already has valid matchedStandpunten, summary, and matching configured otherPartiesStances on topic & docs
  if (
    !forceStandpunten &&
    topic.matchedStandpunten &&
    topic.matchedStandpunten.length > 0 &&
    topic.standpuntSummary &&
    hasMatchingOtherParties &&
    allDocsHaveMatchingOtherParties
  ) {
    const rebranded = rebrandExistingStandpuntenIfNeeded(topic, branding);
    if (!rebranded.changed) {
      return topic;
    }
    const rebrandedDocs = (topic.documents || []).map((doc) => ({
      ...doc,
      matchedStandpunten: Array.isArray(doc.matchedStandpunten)
        ? doc.matchedStandpunten.map((dsp) => ({
            ...dsp,
            matchedReason: dsp.matchedReason ? applyPartyBrandingToText(dsp.matchedReason, branding) : dsp.matchedReason,
          }))
        : doc.matchedStandpunten,
    }));
    return {
      ...topic,
      matchedStandpunten: rebranded.matchedStandpunten,
      standpuntSummary: rebranded.standpuntSummary,
      documents: rebrandedDocs,
    };
  }

  // Preserve manual edits while enriching/updating automatic matches
  const manualEdits = (topic.matchedStandpunten || []).filter((m) => m.manuallyAdjusted);
  const existingAuto = forceStandpunten
    ? []
    : (topic.matchedStandpunten || []).filter((m) => !m.manuallyAdjusted);

  let combinedMatched: MatchedStandpunt[];
  let baselineSummary: TopicStandpuntSummary;

  if (existingAuto.length > 0) {
    const rebranded = rebrandExistingStandpuntenIfNeeded(topic, branding);
    combinedMatched = rebranded.matchedStandpunten;
    baselineSummary = rebranded.standpuntSummary || matchStandpuntenForTopic(topic, branding).summary;
  } else {
    const { matched: autoMatched, summary } = matchStandpuntenForTopic(topic, branding);
    combinedMatched = [...manualEdits];
    for (const am of autoMatched) {
      if (!combinedMatched.some((m) => m.hoofdstukNr === am.hoofdstukNr && m.standpuntNr === am.standpuntNr)) {
        combinedMatched.push(am);
      }
    }
    baselineSummary = summary;
  }

  // Recalculate summary
  const positiefCount = combinedMatched.filter((m) => m.stance === "positief").length;
  const negatiefCount = combinedMatched.filter((m) => m.stance === "negatief").length;
  const genuanceerdCount = combinedMatched.filter((m) => m.stance === "genuanceerd").length;

  let primaryStance: "positief" | "negatief" | "gemengd" | "neutraal" = baselineSummary.primaryStance;
  let summaryText = applyPartyBrandingToText(baselineSummary.summaryText || "", branding);

  if (combinedMatched.length > 0) {
    if (negatiefCount > 0 && positiefCount === 0) {
      primaryStance = "negatief";
      summaryText = `${partyLabel} staat KRITISCH / NEGATIEF t.a.v. dit onderwerp (${negatiefCount} ${negatiefCount === 1 ? "standpunt" : "standpunten"}).`;
    } else if (positiefCount > 0 && negatiefCount === 0) {
      primaryStance = "positief";
      summaryText = `${partyLabel} staat POSITIEF / VOOR t.a.v. dit onderwerp (${positiefCount} ${positiefCount === 1 ? "standpunt" : "standpunten"}).`;
    } else if (positiefCount > 0 && negatiefCount > 0) {
      primaryStance = "gemengd";
      summaryText = `Gemengde stellingname: ${positiefCount} positief, ${negatiefCount} kritisch/negatief.`;
    } else {
      primaryStance = "positief";
      summaryText = `Genuanceerd fractiestandpunt met specifieke lokale randvoorwaarden.`;
    }
  } else {
    primaryStance = "neutraal";
    summaryText = "Geen direct partijstandpunt gekoppeld aan dit agendapunt.";
  }

  const topicOtherParties = hasMatchingOtherParties
    ? topic.otherPartiesStances!
    : matchOtherPartiesForTopic(topic, activeManifestos);

  // Enrich documents
  const enrichedDocs = (topic.documents || []).map((doc) => {
    const rawDocStandpunten =
      !forceStandpunten && doc.matchedStandpunten && doc.matchedStandpunten.length > 0
        ? doc.matchedStandpunten.map((dsp) => ({
            ...dsp,
            matchedReason: dsp.matchedReason ? applyPartyBrandingToText(dsp.matchedReason, branding) : dsp.matchedReason,
          }))
        : matchStandpuntenForDocument(doc, combinedMatched);
    const docOtherParties =
      !forceOtherParties && samePartyIds(doc.otherPartiesStances, activeManifestos)
        ? doc.otherPartiesStances
        : matchOtherPartiesForDocument(doc, topic, activeManifestos);
    return {
      ...doc,
      matchedStandpunten: rawDocStandpunten.length > 0 ? rawDocStandpunten : undefined,
      otherPartiesStances: docOtherParties,
    };
  });

  return {
    ...topic,
    matchedStandpunten: combinedMatched,
    standpuntSummary: {
      total: combinedMatched.length,
      positiefCount,
      negatiefCount,
      genuanceerdCount,
      primaryStance,
      summaryText,
      keyArguments: combinedMatched.map((m) => m.explanation),
    },
    otherPartiesStances: topicOtherParties,
    documents: enrichedDocs,
  };
}
