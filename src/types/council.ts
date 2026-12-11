export type OtherPartyId = "BGL" | "CDA" | "D66" | "CPB" | "VVD" | "CU" | "STEM" | "PRO";

export type OtherPartyStanceType = "positief" | "negatief" | "genuanceerd" | "geen_standpunt";

export interface OtherPartyStanceItem {
  partyId: OtherPartyId;
  partyName: string; // e.g. "BGL", "CDA", "D66", "CPB", "VVD", "CU", "STEM", "PRO (GroenLinks-PvdA)"
  partyFullName: string;
  stance: OtherPartyStanceType;
  stanceLabel: string;
  explanation: string;
  verbatimQuote?: string;
  chapterOrSection?: string;
  programPdfUrl?: string;
}

export interface FactionControlQuestion {
  id: string;
  partyId: OtherPartyId;
  partyName: string;
  question: string;
  programBasisQuote: string;
  programChapter?: string;
  programPdfUrl?: string;
}

export interface CouncilDocument {
  id: string; // Document GUID or unique hash
  title: string;
  url: string; // e.g., https://steenwijkerland.bestuurlijkeinformatie.nl/Agenda/Document/...
  fileType?: string; // e.g. "PDF", "DOCX"
  viewedBy?: {
    username: string;
    fullName?: string;
    viewedAt: string;
  }[];
  // Diff checker metadata
  addedAt?: string; // When this document was first indexed
  isLateDump?: boolean; // Added within 48h before the meeting (the classic Friday dump)
  isNewAfterCompile?: boolean; // Document added after a support dossier was compiled
  // Partijprogramma & Standpunten koppeling per document
  matchedStandpunten?: DocumentMatchedStandpunt[];
  // Verwachte posities van de andere 8 raadsfracties op basis van hun verkiezingsprogramma's
  otherPartiesStances?: OtherPartyStanceItem[];
}

export type StandpuntStance = "positief" | "negatief" | "genuanceerd";

export interface MatchedStandpunt {
  id?: string;
  hoofdstukNr: number;
  hoofdstukTitel: string;
  standpuntNr: number;
  standpuntTitel: string;
  standpuntText: string;
  stance: StandpuntStance; // "positief" = voor / ondersteunend | "negatief" = tegen / kritisch / afwijzend | "genuanceerd" = voorwaardelijk / gemengd
  explanation: string; // Waarom Onafhankelijk Steenwijkerland (OSL) deze positie inneemt t.a.v. dit onderwerp
  relevanceScore: number; // 0 - 100
  matchedKeywords: string[];
  sourceDocumentTitles?: string[];
  citedPassage?: string; // Geciteerde passage of feitelijke referentie uit de gescande raadsstukken
  manuallyAdjusted?: boolean;
  adjustedBy?: string;
  adjustedAt?: string;
}

export interface DocumentMatchedStandpunt {
  hoofdstukNr: number;
  standpuntNr: number;
  standpuntTitel: string;
  stance: StandpuntStance;
  matchedReason?: string;
  citedPassage?: string; // Geciteerde passage uit dit specifieke document
}

export interface TopicStandpuntSummary {
  total: number;
  positiefCount: number;
  negatiefCount: number;
  genuanceerdCount: number;
  primaryStance: "positief" | "negatief" | "gemengd" | "neutraal";
  summaryText: string;
  keyArguments?: string[];
}

export interface CouncilTopicDiffAlert {
  id: string;
  topicId: string;
  detectedAt: string; // ISO timestamp
  type: "new_document" | "updated_document" | "removed_document" | "content_update";
  documentTitle?: string;
  documentUrl?: string;
  documentId?: string;
  summary: string;
  isDumpAlert: boolean; // True if within 48h before meeting (vrijdagmiddag-dump)
  hoursBeforeMeeting?: number;
  dismissed?: boolean;
  dismissedAt?: string;
  dismissedBy?: string;
}

export interface CouncilTopicNote {
  id: string;
  authorUsername: string;
  authorName: string;
  documentId?: string | null; // Optional: linked to a specific document
  documentTitle?: string | null;
  note: string;
  source?: "fractie" | "ledenfeedback";
  memberEmail?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface CouncilStructuredContribution {
  pijn: string;
  eis: string;
  pivot: string;
  spons: string;
  klemzet: string;
  dictum: string;
}

export interface CouncilAgendaTopic {
  id: string; // Topic ID or generated slug
  meetingId: string;
  meetingDate: string; // YYYY-MM-DD
  meetingDateDisplay: string; // e.g. "dinsdag 8 december 2026"
  meetingTitle: string; // e.g. "Raadsvergadering (Oordeelsvormend)", "Oordeelsvorming"
  meetingType: string; // e.g. "Oordeelsvormend", "Besluitvormend", etc.
  agendaItemNumber?: string; // e.g. "4.1" or "5"
  category: "Oordeelvorming - bespreekstukken" | "Oordeelvorming - hamerstukken" | "Hamerstukken" | "Informatief" | "Overig" | string;
  title: string;
  description?: string;
  assignedTo?: string | null; // username of assigned council member/fractielid
  assignedName?: string | null; // full name of assigned member
  assignedMemberAvatar?: string | null;
  assignedMemberRole?: string | null;
  assignedMemberId?: string | null;
  assignedAt?: string | null;
  documents: CouncilDocument[];
  notes: CouncilTopicNote[];
  isArchived: boolean;
  archivedAt?: string | null;
  sourceUrl?: string;
  scrapedAt: string;

  // Politieke Markt & Raadsvergadering contributions
  bijdragePolitiekeMarkt?: string;
  bijdragePolitiekeMarktStructured?: CouncilStructuredContribution;
  bijdragePolitiekeMarktUpdatedBy?: string;
  bijdragePolitiekeMarktUpdatedAt?: string;

  bijdrageRaadsvergadering?: string;
  bijdrageRaadsvergaderingStructured?: CouncilStructuredContribution;
  bijdrageRaadsvergaderingUpdatedBy?: string;
  bijdrageRaadsvergaderingUpdatedAt?: string;

  // Status & Hamerstuk handling
  status?: "in_behandeling" | "hamerstuk_afgehandeld" | "bespreekstuk" | "afgerond" | "geparkeerd" | string;
  hamerstukAfgehandeldAt?: string | null;
  hamerstukAfgehandeldBy?: string | null;

  // Geparkeerd status & reden
  isParked?: boolean;
  parkedReason?: string;
  parkedAt?: string | null;
  parkedBy?: string | null;
  previousCategory?: string | null;

  // Ondersteuningsdossier & Dossiersysteem koppeling
  compiledDossier?: SupportDossier | null;
  linkedDossierSlug?: string | null;
  linkedDossierId?: string | null;

  // Diff Checker & Vrijdagmiddag-dump Detection
  hasRecentDump?: boolean; // True if a late document was added (<48h before meeting)
  hasDocumentDiff?: boolean; // True if unacknowledged document changes exist
  lastDiffDetectedAt?: string | null;
  diffAlerts?: CouncilTopicDiffAlert[];
  hasNewDocumentsSinceCompile?: boolean;
  newDocumentsCountSinceCompile?: number;

  // Gemeente isolatie, bronprovider & Geografische wijken
  source?: "ibabs" | "notubiz" | string;
  meetingUrl?: string;
  municipality?: "steenwijkerland" | string;
  wijken?: string[];

  // Gekoppelde Partijstandpunten (/standpunten) & Stem/Stellingname Analyse
  matchedStandpunten?: MatchedStandpunt[];
  standpuntSummary?: TopicStandpuntSummary;

  // Verwachte posities van de andere 8 raadsfracties op basis van hun verkiezingsprogramma's
  otherPartiesStances?: OtherPartyStanceItem[];
}

export interface DossierEvidenceItem {
  id: string;
  sourceDocName: string;
  sourceDocUrl?: string;
  page: number;
  quote: string;
  finding: string;
  type: "contradictie" | "toezegging" | "beleidswijziging" | "financieel" | "historisch_feit";
  contradictionWith?: {
    sourceDocName: string;
    sourceDocUrl?: string;
    page: number;
    quote: string;
  };
}

export interface SupportDossier {
  id: string;
  topicId: string;
  topicTitle: string;
  compiledAt: string;
  compiledBy?: string;
  status: "compleet" | "geen_referenties" | "fout";
  historischeLijn: string;
  bewijslast: DossierEvidenceItem[];
  klemzetVragen: string[];
  fractieVragen?: FactionControlQuestion[];
  gefilterdeDocumenten: {
    filename: string;
    title: string;
    dossier: string;
    url: string;
    pageCount?: number;
    matchedTags?: string[];
  }[];
  linkedDossierSlug?: string;
  linkedDossierId?: string;
  rawAnalysis?: string;
}

export interface CouncilMeetingScrapeSummary {
  lastScrapedAt: string;
  totalMeetingsScraped: number;
  totalTopics: number;
  bespreekstukkenCount: number;
  archivedCount: number;
  status: "idle" | "scraping" | "success" | "error";
  errorMessage?: string;
  // Diff checker & Watchdog telemetry
  lastDiffCheckAt?: string;
  diffsDetectedCount?: number;
  lateDumpsDetectedCount?: number;
  activePollingIntervalMinutes?: number;
  nextExpectedCheckAt?: string;
}

export interface ToezeggingAttachment {
  id?: string;
  title: string;
  url: string;
  fileType?: string;
}

export interface ToezeggingItem {
  id: string; // Numeral ID e.g. "308"
  rowId: string; // GUID e.g. "abe5123b-609d-4337-8bd4-be0d64f6b84f"
  datumRaad: string; // "DD-MM-YYYY" or ISO
  onderwerp: string;
  toezegging?: string;
  toelichting?: string;
  standVanZaken?: string;
  portefeuillehouder: string;
  deadline?: string | null;
  datumAfdoening?: string | null;
  status: "Afgehandeld" | "Openstaand" | "Verlopen";
  isAfgedaan: boolean;
  agendapuntTitle?: string;
  agendapuntUrl?: string;
  bijlagen?: ToezeggingAttachment[];
  municipality?: "steenwijkerland" | string;
  updatedAt: string;
}

export interface ToezeggingStats {
  total: number;
  openstaand: number;
  afgehandeld: number;
  verlopen: number;
  perPortefeuillehouder: Record<string, number>;
  perJaar: Record<string, number>;
  lastSyncedAt: string;
}

