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
      "dorpsraden", "inloopavond", "omwonendenberaad", "samenspraak", "zienswijzen"
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) eist echte burgerparticipatie vooraf en versterking van wijk- en dorpsraden in plaats van schijninspraak achteraf.",
    weight: 8,
  },
  {
    id: "h1_kerntaken",
    hoofdstukNr: 1,
    standpuntNr: 4,
    stance: "positief",
    keywords: ["kerntaken", "rekenkamer", "rekenkameronderzoek", "doelmatigheid", "rechtmatigheid", "ombudsfunctie", "controle"],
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
      "opgelegd door rijk", "provinciale dwang", "bovenlokaal dictaat"
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wijst externe dwangmaatregelen en inbreuk op de lokale autonomie van Steenwijkerland resoluut af.",
    weight: 10,
  },
  {
    id: "h1_regiosamenwerking",
    hoofdstukNr: 1,
    standpuntNr: 7,
    stance: "negatief",
    keywords: [
      "gemeenschappelijke regeling", "regio ijsselland", "res west-overijssel", "regionale energiestrategie",
      "bovenlokaal overleg", "ggd ijsselland", "omgevingsdienst ijsselland", "veiligheidsregio ijsselland"
    ],
    docKeywords: ["regiovisie", "regionaal beleid", "begroting regio", "ontwerpbegroting 2027"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) waakt voor uitholling van de gemeenteraad door ondoorzichtige regionale samenwerkingsverbanden waar de kiezer geen grip op heeft.",
    weight: 7,
  },
  {
    id: "h1_subsidie_activisme",
    hoofdstukNr: 1,
    standpuntNr: 11,
    stance: "negatief",
    keywords: ["activistische", "diversiteitsbeleid", "ideologisch", "sdg", "duurzaamheidsdoelen", "ngo subsidie"],
    explanation: "Geen gemeentelijke subsidies aan activistische clubs of ideologisch sturende programma's.",
    weight: 7,
  },

  // HOOFDSTUK 2: Veiligheid & Handhaving
  {
    id: "h2_zichtbare_handhaving",
    hoofdstukNr: 2,
    standpuntNr: 1,
    stance: "positief",
    keywords: [
      "handhaving", "boa", "politie", "stationsgebied", "fietsenstalling", "toezicht en handhaving",
      "veiligheid op straat", "veiligheidsregio", "brandweer", "blauwe lampen", "wijkagent"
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
      "participatiewet handhaving", "fraude", "veiligheidsplan"
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) staat voor een daadkrachtige aanpak van overlast en lik-op-stuk beleid tegen intimidatie en verloedering.",
    weight: 8,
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

  // HOOFDSTUK 4: Identiteit, Cultuur & Erfgoed
  {
    id: "h4_evenementen_tradities",
    hoofdstukNr: 4,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["evenementenbeleid", "evenement", "dorpsfeest", "corso", "bloemencorso", "tradities", "vrijwilligers"],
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
      "erfgoed", "monument", "monumenten", "historisch", "historische kern", "molen", "kerk",
      "giethoornse brug", "beweegbare brug", "dwarsgracht bruggen", "cultuurhistorie"
    ],
    explanation: "Behoud en herstel van beeldbepalend lokaal erfgoed, zoals historische vaarwegen en karakteristieke bruggen in Dwarsgracht en Giethoorn.",
    weight: 9,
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
    keywords: ["subsidieverordening", "subsidiebeleid", "subsidieaanvraag"],
    explanation: "Elke gemeentelijke subsidie moet een aantoonbare en directe meerwaarde hebben voor onze eigen inwoners en dorpen.",
    weight: 7,
  },

  // HOOFDSTUK 5: Wonen, Bouwen & Ruimtelijke Ontwikkeling
  {
    id: "h5_voorrang_inwoners",
    hoofdstukNr: 5,
    standpuntNr: 1,
    stance: "positief",
    keywords: [
      "volkshuisvesting", "volkshuisvestingsprogramma", "toewijzing", "sociale huur", "lokale binding",
      "woningtoewijzing", "urgentie", "woonvisie", "woondeal", "woonagenda", "jongerenhuisvesting"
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
      "statushouders", "taakstelling statushouders", "taakstelling", "aandachtsgroepen statushouders"
    ],
    docKeywords: ["statushouders", "taakstelling", "vergunninghouders"],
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
      "goedkope koop", "betaalbaar segment", "middeninkomens", "volkshuisvestingsprogramma", "volkshuisvesting"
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
      "middenhuur", "vrije huur", "sociale huurwoningen", "corporaties", "wetland wonen", "woonconcept",
      "prestatieafspraken", "huurdersverenigingen", "volkshuisvestingsprogramma"
    ],
    docKeywords: ["middenhuur", "sociale huur", "corporaties", "prestatieafspraken"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) wil een gezonde en evenwichtige huurmarkt met ruimte voor middenhuur en particuliere initiatieven.",
    weight: 8,
  },
  {
    id: "h5_transformatie_leegstand",
    hoofdstukNr: 5,
    standpuntNr: 5,
    stance: "positief",
    keywords: [
      "transformatie", "leegstaand vastgoed", "leegstand", "omvorming", "vab", "agrarische bebouwing",
      "vrijkomende agrarische bebouwing", "herbestemming", "inbreiding"
    ],
    docKeywords: ["leegstaand vastgoed", "transformatie", "agrarische bebouwing", "vab"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) stimuleert de transformatie van leegstaande gebouwen en agrarische opstallen naar woningen voor inwoners.",
    weight: 8,
  },
  {
    id: "h5_doorstroming_ouderen",
    hoofdstukNr: 5,
    standpuntNr: 6,
    stance: "positief",
    keywords: [
      "doorstroming", "nultredenwoningen", "geclusterd wonen", "seniorenwoningen", "ouderenwoningen",
      "hofjes", "knarrenhof", "levensloopbestendig", "zorggeschikte woningen", "woonzorgvisie"
    ],
    docKeywords: ["nultredenwoningen", "geclusterd wonen", "doorstroming", "senioren", "zorggeschikt"],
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
      "laagbouw", "dorpskarakter"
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
      "mantelzorgwoning", "deregulering", "bouwregels vereenvoudigen"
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
      "wijkvernieuwing", "openbare ruimte"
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
      "tam-omgevingsplan", "omgevingsplan", "bestemmingsplan", "woonschepen", "cornelisgracht", "bouwverordening",
      "sint jansklooster", "blokzijl", "vollenhove", "wanneperveen", "paasloo", "zuidveen", "giethoorn", "ossenzijl",
      "kleine kernen", "dorpsidentiteit", "maatwerk in elke kern"
    ],
    docKeywords: ["omgevingsplan", "ontwerpbesluit", "toelichting bestemmingsplan", "regels", "verbeelding", "uitwerking per kern"],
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
      "wet regie op de volkshuisvesting", "rijkssturing", "woondeal"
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
    keywords: ["randweg", "randweg blokzijl", "tracekeuze", "ontlastingsweg", "doorstroming", "verkeersveiligheid"],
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
      "onttrekken openbaar verkeer", "tussenbroekweg", "steenwijkerdiep", "afsluiten weg", "wegonttrekking"
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) is kritisch op het zomaar onttrekken of afsluiten van openbare wegen of vaarwegen ten nadele van bereikbaarheid van aanwonenden.",
    weight: 9,
  },
  {
    id: "h6_parkeerbeleid",
    hoofdstukNr: 6,
    standpuntNr: 3,
    stance: "negatief",
    keywords: ["parkeerregulering", "parkeertarieven", "betaald parkeren", "parkeerheffing", "verordening parkeerregulering"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) verzet zich tegen het uitbreiden van betaald parkeren en tariefsverhogingen; parkeren moet toegankelijk en betaalbaar blijven.",
    weight: 9,
  },
  {
    id: "h6_fietspaden_en_stations",
    hoofdstukNr: 6,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["fietsenstalling", "station steenwijk", "fietspad", "fietspaden", "snelfietsroute"],
    explanation: "Verbetering van veilige fietsverbindingen en moderne voorzieningen bij stations zonder bureaucratische ballast.",
    weight: 8,
  },
  {
    id: "h6_autoluw_giethoorn",
    hoofdstukNr: 6,
    standpuntNr: 12,
    stance: "genuanceerd",
    keywords: ["autoluw", "binnenpad", "kerkweg", "giethoorn autoluw"],
    explanation: "Genuanceerd standpunt: bescherming van de leefbaarheid in Giethoorn is nodig, mits bewoners, ondernemers en leveranciers ongehinderd toegang houden.",
    weight: 8,
  },

  // HOOFDSTUK 7: Economie, Ondernemerschap & Bedrijvigheid
  {
    id: "h7_lagere_lasten",
    hoofdstukNr: 7,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["ozb", "onroerendezaakbelasting", "lastenverlichting", "belastingverlaging", "geen nieuwe lasten"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) pleit voor lagere gemeentelijke belastingen (OZB) en blokkeert lastenverzwaringen voor inwoners en MKB.",
    weight: 9,
  },
  {
    id: "h7_geen_lastenverhoging",
    hoofdstukNr: 7,
    standpuntNr: 2,
    stance: "negatief",
    keywords: ["heffingen", "tariefsverhoging", "milieutoeslag", "legesverhoging", "bouwleges"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) stemt tegen nieuwe heffingen en tegen verhoging van gemeentelijke leges en lasten.",
    weight: 8,
  },
  {
    id: "h7_winkels_en_ondernemers",
    hoofdstukNr: 7,
    standpuntNr: 3,
    stance: "positief",
    keywords: ["ondernemers", "bedrijvigheid", "minder regeldruk", "deregulering", "vergunningverlening versnellen"],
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
      "zorg", "schuldhulpverlening", "mantelzorg", "gecertificeerde instellingen", "sociaal domein"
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
    keywords: ["rekenkamerrapport leefbaarheid", "voorzieningenniveau onder jongeren", "jongeren", "jeugdvoorzieningen"],
    explanation: "Behoud en verbetering van voorzieningen, ontmoetingsplekken en toekomstperspectief voor onze eigen jongeren in alle dorpen.",
    weight: 9,
  },
  {
    id: "h8_dorpssportverenigingen",
    hoofdstukNr: 8,
    standpuntNr: 11,
    stance: "positief",
    keywords: ["fc oldemarkt", "veldverlichting", "sport", "sportvereniging", "subsidie veldverlichting", "kindcentrum"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) steunt investeringen in dorpssportverenigingen en voorzieningen zoals veldverlichting voor FC Oldemarkt.",
    weight: 10,
  },

  // HOOFDSTUK 9: Milieu & Energie
  {
    id: "h9_geen_windmolens",
    hoofdstukNr: 9,
    standpuntNr: 2,
    stance: "negatief",
    keywords: [
      "windenergie", "windmolen", "windmolens", "windturbines", "windpark", "locaties voor windenergie",
      "megawindturbines", "zoekgebied wind", "res zoekgebied"
    ],
    explanation: "Onafhankelijk Steenwijkerland (OSL) is faliekant TEGEN megawindturbines in Steenwijkerland. Geen horizonvervuiling, slagschaduw of aantasting van onze leefomgeving.",
    weight: 15,
  },
  {
    id: "h9_geen_zonnevelden_landbouw",
    hoofdstukNr: 9,
    standpuntNr: 2,
    stance: "negatief",
    keywords: ["zonnepark op landbouwgrond", "zonneweide weiland", "zonneveld agrarisch", "grootschalig zonnepark"],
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
    id: "h9_natuur_en_landschap",
    hoofdstukNr: 9,
    standpuntNr: 7,
    stance: "positief",
    keywords: ["natuurverbinding", "natuurverbinding ossenzijl", "weerribben", "wieden", "natuurbeheer"],
    explanation: "Bescherming van de unieke natuur in Weerribben-Wieden, in harmonie met omwonenden, agrariërs en lokale gebruikers.",
    weight: 8,
  },

  // HOOFDSTUK 10: Nieuwe Technologie, Privacy & Vrijheid
  {
    id: "h10_keuzevrijheid_dienstverlening",
    hoofdstukNr: 10,
    standpuntNr: 1,
    stance: "positief",
    keywords: ["digitaal loket", "dienstverlening", "fysiek loket", "contant betalen", "toegankelijkheid"],
    explanation: "Moderne digitale dienstverlening is prima, maar het fysieke gemeenteloket en contant betalen moeten te allen tijde gegarandeerd blijven.",
    weight: 8,
  },
  {
    id: "h10_privacy_informatiebeveiliging",
    hoofdstukNr: 10,
    standpuntNr: 8,
    stance: "positief",
    keywords: ["informatiebeveiliging", "rekenkameronderzoek informatiebeveiliging", "privacy", "cybersecurity", "datalek", "persoonsgegevens"],
    explanation: "Onafhankelijk Steenwijkerland (OSL) eist strikte bescherming van burgerdata, privacy by design en scherpe informatiebeveiliging door de gemeente.",
    weight: 10,
  },
];

/**
 * Match standpoints for a given topic based on its title, description, category, and document titles.
 */
export function matchStandpuntenForTopic(
  topic: CouncilAgendaTopic,
  branding?: StandpuntBrandingContext
): {
  matched: MatchedStandpunt[];
  summary: TopicStandpuntSummary;
} {
  const partyLabel = formatBrandingPartyLabel(branding);
  const titleText = (topic.title || "").toLowerCase();
  const descText = (topic.description || "").toLowerCase();
  const catText = (topic.category || "").toLowerCase();
  const docTitles = (topic.documents || []).map((d) => d.title.toLowerCase());
  const combinedText = `${titleText} ${descText} ${catText} ${docTitles.join(" ")}`;

  const scoredMatches: {
    rule: PolicyRule;
    score: number;
    matchedKeywords: string[];
    sourceDocs: string[];
  }[] = [];

  for (const rule of POLICY_RULES) {
    let score = 0;
    const matchedKeywords: string[] = [];
    const sourceDocs: string[] = [];

    // Check primary keywords in title (highest weight)
    for (const kw of rule.keywords) {
      const kwLower = kw.toLowerCase();
      if (titleText.includes(kwLower)) {
        score += (rule.weight || 10) * 3;
        matchedKeywords.push(kw);
      } else if (descText.includes(kwLower)) {
        score += (rule.weight || 10) * 1.5;
        matchedKeywords.push(kw);
      }
    }

    // Check document titles
    for (const doc of topic.documents || []) {
      const dTitle = doc.title.toLowerCase();
      let docMatched = false;

      for (const kw of rule.keywords) {
        const kwLower = kw.toLowerCase();
        if (dTitle.includes(kwLower)) {
          score += 6;
          docMatched = true;
          if (!matchedKeywords.includes(kw)) matchedKeywords.push(kw);
        }
      }

      if (rule.docKeywords) {
        for (const dkw of rule.docKeywords) {
          if (dTitle.includes(dkw.toLowerCase())) {
            score += 8;
            docMatched = true;
            if (!matchedKeywords.includes(dkw)) matchedKeywords.push(dkw);
          }
        }
      }

      if (docMatched) {
        sourceDocs.push(doc.title);
      }
    }

    if (score >= 10 && matchedKeywords.length > 0) {
      scoredMatches.push({
        rule,
        score: Math.min(100, Math.round(score)),
        matchedKeywords: Array.from(new Set(matchedKeywords)),
        sourceDocs: Array.from(new Set(sourceDocs)),
      });
    }
  }

  // STEP 2: Dynamic Full-Program Standpoint Indexing across all 136 Standpoints
  // Scans all 10 chapters and standpoints in the party program for semantic matches
  for (const h of hoofdstukken) {
    for (const s of h.standpunten) {
      // Skip if already matched with high score from curated rules
      const existingRule = scoredMatches.find(
        (m) => m.rule.hoofdstukNr === h.nr && m.rule.standpuntNr === s.nr && m.score > 40
      );
      if (existingRule) continue;

      const sTitleLower = s.titel.toLowerCase();
      const sBodyLower = s.standpunt.toLowerCase();

      // Extract distinctive tokens (length >= 4, excluding stop words)
      const stopWords = new Set([
        "voor", "door", "naar", "over", "onze", "zijn", "haar", "wordt", "hebben", "geen",
        "niet", "moet", "willen", "steunt", "vindt", "gemeente", "steenwijkerland", "inwoners",
        "alle", "deze", "waar", "gezien", "worden", "zullen", "kunnen", "onder", "tegen"
      ]);

      const titleTokens = sTitleLower
        .replace(/[^\w\s-]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !stopWords.has(w));

      let dynScore = 0;
      const dynMatchedKw: string[] = [];
      const dynSourceDocs: string[] = [];

      for (const token of titleTokens) {
        if (titleText.includes(token)) {
          dynScore += 16;
          dynMatchedKw.push(token);
        } else if (descText.includes(token)) {
          dynScore += 8;
          dynMatchedKw.push(token);
        }

        for (const doc of topic.documents || []) {
          const dTitle = doc.title.toLowerCase();
          if (dTitle.includes(token)) {
            dynScore += 6;
            if (!dynMatchedKw.includes(token)) dynMatchedKw.push(token);
            if (!dynSourceDocs.includes(doc.title)) dynSourceDocs.push(doc.title);
          }
        }
      }

      if (dynScore >= 14 && dynMatchedKw.length > 0) {
        // Derive stance dynamically based on party standpunt tone
        let dynamicStance: StandpuntStance = "positief";
        if (
          sTitleLower.includes("geen") ||
          sTitleLower.includes("stop") ||
          sTitleLower.includes("afwijzen") ||
          sTitleLower.includes("verzet") ||
          sTitleLower.includes("tegen") ||
          sBodyLower.includes("wijst af") ||
          sBodyLower.includes("geen sprake") ||
          sBodyLower.includes("faliekant tegen") ||
          sBodyLower.includes("verzet zich")
        ) {
          dynamicStance = "negatief";
        } else if (
          sTitleLower.includes("mits") ||
          sTitleLower.includes("balans") ||
          sTitleLower.includes("voorwaarde") ||
          sTitleLower.includes("maatwerk") ||
          sBodyLower.includes("mits") ||
          sBodyLower.includes("in overleg")
        ) {
          dynamicStance = "genuanceerd";
        }

        const dynamicRule: PolicyRule = {
          id: `dyn_h${h.nr}_s${s.nr}`,
          hoofdstukNr: h.nr,
          standpuntNr: s.nr,
          stance: dynamicStance,
          keywords: dynMatchedKw,
          explanation: `Onafhankelijk Steenwijkerland (OSL) toetst dit raadsvoorstel aan Hoofdstuk ${h.nr} (${h.titel}): ${s.titel}. Standpunt: "${s.standpunt.slice(0, 160)}..."`,
          weight: 10,
        };

        scoredMatches.push({
          rule: dynamicRule,
          score: Math.min(95, Math.round(dynScore)),
          matchedKeywords: Array.from(new Set(dynMatchedKw)),
          sourceDocs: Array.from(new Set(dynSourceDocs)),
        });
      }
    }
  }

  // STEP 3: Systematic Cross-Cutting Political Intersections
  // Every substantial council proposal intersects with fundamental democratic, financial or autonomy principles:
  
  // A. Financial Discipline / Costs check (Hoofdstuk 10.1 & Hoofdstuk 1.12)
  const isFinancialProposal =
    combinedText.includes("begroting") ||
    combinedText.includes("krediet") ||
    combinedText.includes("financ") ||
    combinedText.includes("subsidie") ||
    combinedText.includes("investering") ||
    combinedText.includes("kosten") ||
    combinedText.includes("tarieven") ||
    combinedText.includes("ozb") ||
    combinedText.includes("rekenkamer");

  if (isFinancialProposal) {
    scoredMatches.push({
      rule: {
        id: "cross_fin_discipline",
        hoofdstukNr: 1,
        standpuntNr: 12,
        stance: "genuanceerd",
        keywords: ["financiële discipline", "investeringen", "begrotingskader"],
        explanation: "Onafhankelijk Steenwijkerland (OSL) hanteert strikte financiële discipline: belastinggeld van inwoners mag alleen doelmatig en zonder verspilling worden ingezet.",
      },
      score: 72,
      matchedKeywords: ["financiële toetsing", "begroting"],
      sourceDocs: [],
    });
  }

  // B. Citizen Consultation & Village Council Participation (Hoofdstuk 1.3)
  const isSpatialOrVisionProposal =
    combinedText.includes("visie") ||
    combinedText.includes("omgevingsplan") ||
    combinedText.includes("bestemmingsplan") ||
    combinedText.includes("ontwikkeling") ||
    combinedText.includes("project") ||
    combinedText.includes("dorpskern") ||
    combinedText.includes("initiatief") ||
    combinedText.includes("zienswijz");

  if (isSpatialOrVisionProposal) {
    scoredMatches.push({
      rule: {
        id: "cross_dorpsparticipatie",
        hoofdstukNr: 1,
        standpuntNr: 3,
        stance: "positief",
        keywords: ["burgerparticipatie", "dorpsraden", "omwonenden"],
        explanation: "Onafhankelijk Steenwijkerland (OSL) eist dat omwonenden en de betrokken dorps- of wijkraden vroegtijdig en volwaardig worden betrokken bij de besluitvorming.",
      },
      score: 75,
      matchedKeywords: ["inwonersparticipatie", "dorpsraden"],
      sourceDocs: [],
    });
  }

  // C. Deregulation & Bureaucracy Reduction (Hoofdstuk 7.3)
  const isRegulatoryProposal =
    combinedText.includes("verordening") ||
    combinedText.includes("beleidsregel") ||
    combinedText.includes("dereguler") ||
    combinedText.includes("regels") ||
    combinedText.includes("vergunning") ||
    combinedText.includes("leges");

  if (isRegulatoryProposal) {
    scoredMatches.push({
      rule: {
        id: "cross_deregulering",
        hoofdstukNr: 7,
        standpuntNr: 3,
        stance: "positief",
        keywords: ["deregulering", "minder regeldruk", "bureaucratie"],
        explanation: "Onafhankelijk Steenwijkerland (OSL) pleit voor minder regeldruk en het schrappen van overbodige bureaucratie voor inwoners en lokale ondernemers.",
      },
      score: 70,
      matchedKeywords: ["minder regeldruk", "deregulering"],
      sourceDocs: [],
    });
  }

  // Deduplicate by chapter & standpoint nr, keeping highest score
  const uniqueMatchesMap = new Map<string, typeof scoredMatches[0]>();
  for (const m of scoredMatches) {
    const key = `${m.rule.hoofdstukNr}-${m.rule.standpuntNr}`;
    const existing = uniqueMatchesMap.get(key);
    if (!existing || m.score > existing.score) {
      uniqueMatchesMap.set(key, m);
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
      primaryStance = "positief"; // fallback if only nuanced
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
 */
export function matchStandpuntenForDocument(
  doc: CouncilDocument,
  topicMatchedStandpunten: MatchedStandpunt[] = []
): DocumentMatchedStandpunt[] {
  const dTitle = (doc.title || "").toLowerCase();
  const results: DocumentMatchedStandpunt[] = [];

  for (const ms of topicMatchedStandpunten) {
    // If this document is listed as a source doc, or its keywords appear in the document title
    const isDocSource = ms.sourceDocumentTitles && ms.sourceDocumentTitles.includes(doc.title);
    const hasKeyword = ms.matchedKeywords.some((kw) => dTitle.includes(kw.toLowerCase()));

    if (isDocSource || hasKeyword) {
      results.push({
        hoofdstukNr: ms.hoofdstukNr,
        standpuntNr: ms.standpuntNr,
        standpuntTitel: ms.standpuntTitel,
        stance: ms.stance,
        matchedReason: ms.explanation,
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

  // Specific topic-sensitive refinements grounded in the party manifestos
  if (lower.includes("windenergie") || lower.includes("windmolen") || lower.includes("windturbine")) {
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
  } else if (lower.includes("zonnecarport") || lower.includes("zon op dak")) {
    stance = "positief";
    explanation = `${passage.stanceSummary} Het benutten van parkeerterreinen (zonnecarports) en bedrijfsdaken voor zonne-energie sluit direct aan bij het verkiezingsprogramma.`;
  } else if (lower.includes("biz") || lower.includes("bedrijveninvesteringszone") || lower.includes("vestingstad")) {
    if (partyId === "BGL" || partyId === "VVD" || partyId === "CDA" || partyId === "D66" || partyId === "CPB") {
      stance = "positief";
    } else {
      stance = "genuanceerd";
    }
  } else if (lower.includes("randweg") && lower.includes("blokzijl")) {
    if (partyId === "VVD" || partyId === "BGL" || partyId === "CDA" || partyId === "CPB") {
      stance = "positief";
    } else if (partyId === "D66" || partyId === "PRO" || partyId === "GL") {
      stance = "genuanceerd";
      explanation = `${passage.stanceSummary} Ten aanzien van nieuwe weginfrastructuur weegt ${partyDisplay} natuur-, landschaps- en duurzaamheidsaspecten zwaar mee.`;
    }
  } else if (lower.includes("parkeerregulering") || lower.includes("parkeertarieven") || lower.includes("betaald parkeren")) {
    if (partyId === "VVD" || partyId === "CPB" || partyId === "STEM") {
      stance = "negatief";
      explanation = `${passage.stanceSummary} Verhoging van parkeerlasten of het bemoeilijken van autobereikbaarheid botst met het verkiezingsprogramma.`;
    }
  } else if (lower.includes("gemeenschappelijke regeling") || lower.includes("ontwerpbegroting") || lower.includes("jaarrekening")) {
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
        const escaped = escapeRegExp(kwLower);
        const rx = kwLower.length <= 4 ? new RegExp(`\\b${escaped}\\b`, "i") : new RegExp(escaped, "i");
        if (rx.test(titleText)) {
          score += 20;
        } else if (rx.test(docTitles)) {
          score += 12;
        } else if (rx.test(descText)) {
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
    docTitleText.includes("raadsvoorstel") ||
    docTitleText.includes("raadsbesluit") ||
    docTitleText.includes("adviesnota") ||
    docTitleText.includes("verordening") ||
    docTitleText.includes("begroting") ||
    docTitleText.includes("omgevingsplan") ||
    docTitleText.includes("bestemmingsplan");

  const combinedDocContext = `${docTitleText} ${topicTitleText}`;

  return manifestos.map((party) => {
    let bestPassage: PartyManifestoPassage | null = null;
    let bestScore = 0;

    for (const passage of party.passages || []) {
      let score = 0;
      for (const kw of passage.keywords || []) {
        const kwLower = String(kw || "").trim().toLowerCase();
        if (!kwLower) continue;
        const escaped = escapeRegExp(kwLower);
        const rx = kwLower.length <= 4 ? new RegExp(`\\b${escaped}\\b`, "i") : new RegExp(escaped, "i");
        if (rx.test(docTitleText)) {
          score += 22;
        } else if (isMainProposalDoc && rx.test(topicTitleText)) {
          score += 14;
        } else if (rx.test(topicTitleText)) {
          score += 10;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestPassage = passage;
      }
    }

    if (bestPassage && bestScore >= 10) {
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
        const escaped = escapeRegExp(kwLower);
        const rx = kwLower.length <= 4 ? new RegExp(`\\b${escaped}\\b`, "i") : new RegExp(escaped, "i");
        if (rx.test(titleText)) {
          score += 20;
        } else if (rx.test(docTitles)) {
          score += 12;
        } else if (rx.test(descText)) {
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
  const partyLabel = formatBrandingPartyLabel(branding);

  const hasMatchingOtherParties =
    !forceOtherParties && samePartyIds(topic.otherPartiesStances, activeManifestos);
  const allDocsHaveMatchingOtherParties =
    !forceOtherParties &&
    (topic.documents || []).every((d) => samePartyIds(d.otherPartiesStances, activeManifestos));

  // Fast-path: If topic already has matchedStandpunten, summary, and matching configured otherPartiesStances on topic & docs
  if (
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
  const existingAuto = (topic.matchedStandpunten || []).filter((m) => !m.manuallyAdjusted);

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
      doc.matchedStandpunten && doc.matchedStandpunten.length > 0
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
