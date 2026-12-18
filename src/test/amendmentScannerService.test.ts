import { describe, it, expect, beforeEach } from "vitest";
import initSqlJs from "sql.js";
import { ensureRaadkijkerSchema } from "../server/sqliteDatabase.js";
import {
  ConfidentialityConfirmationRequiredError,
  DEFAULT_GEMINI_AMENDMENT_MODEL,
  InsufficientProposalTextError,
  detectConfidentialitySignals,
  formatGeminiHttpError,
  normalizeGeminiApiKey,
  normalizeGeminiModelName,
  resolveAmendmentScannerGeminiApiKey,
  runAmendmentScan,
  verifyJudgeEvaluations,
  verifyQuoteInSourceText,
  type GeminiStructuredCallArgs,
  type ProposalAnatomy,
  type VerificationCandidate,
} from "../server/amendmentScannerService.js";
import { isAllowedOfficialUrl } from "../server/safeOutboundFetch.js";

const STEENWIJKERLAND_PROPOSAL_TEXT = `
Raadsvoorstel Gemeente Steenwijkerland
Onderwerp: Vaststellen Nota Gezondheidsbeleid en Preventie 2026-2030 (Wpg / GALA / SPUK)
Datum: 14 mei 2026

Samenvatting
Op grond van de Wet publieke gezondheid (Wpg) stelt de gemeenteraad iedere vier jaar een lokale nota gezondheidsbeleid vast. In dit voorstel wordt het GALA-uitvoeringsprogramma verbonden aan de SPUK-middelen en de lokale doelen voor gezond opgroeien en valpreventie.

Besluit
De raad van de gemeente Steenwijkerland besluit:
1. De Nota Gezondheidsbeleid 2026-2030 vast te stellen inclusief de verwijzing naar de Sustainable Development Goals (SDG's) als beleidsrichtsnoer;
2. De resterende SPUK-middelen uit het GALA-akkoord voor 40% in te zetten op ambtelijke beleidscapaciteit en 60% op directe uitvoering bij verenigingen en dorpshuizen;
3. Het college op te dragen jaarlijks te rapporteren over de voortgang van de Wpg-preventiedoelen.

Argumenten
Want de SPUK-regeling biedt financiële ruimte om lokale sport- en dorpsinitiatieven te ondersteunen zonder verhoging van de lokale lasten.

Kanttekeningen
Maar de structurele rijksbijdrage na 2027 is nog onzeker, waardoor overmatige ambtelijke inzet financiële risico's meebrengt.

Financiën
De kosten worden volledig gedekt uit de specifieke uitkering (SPUK) binnen het Gezond en Actief Leven Akkoord (GALA).
`.trim();

const HOOGEVEEN_PROPOSAL_TEXT = `
Raadsvoorstel Gemeente Hoogeveen
Onderwerp: Definitief Ontwerp en Investeringskrediet Nieuwbouw Zwembad De Dolfijn
Zaaknummer: 2026-0412

Samenvatting
Na afronding van het voorlopig ontwerp ligt nu het Definitief Ontwerp voor de nieuwbouw van het gemeentelijke zwembad voor, inclusief een voorgesteld investeringskrediet en een opslag van 5% voor circulair en biobased bouwen.

Wij besluiten
1. Het Definitief Ontwerp voor de nieuwbouw van het zwembad vast te stellen met een investeringskrediet van EUR 24.500.000;
2. Een budget van 5% binnen de investeringsraming te reserveren voor circulair en biobased bouwen bij de aanbesteding;
3. Het college te machtigen de Europese aanbesteding te starten onder toezicht van een raadscommissie.

Argumenten
Het bestaande zwembad is technisch afgeschreven en energie-intensief. De nieuwbouw waarborgt schoolzwemmen en betaalbare verenigingsuren.

Financiën
De jaarlijkse kapitaallasten worden gedekt uit de meerjarenbegroting en de reserve sportaccommodaties.
`.trim();

const CONFIDENTIAL_DIRECT_PROPOSAL_TEXT = `
GEHEIM — NIET OPENBAAR
Status: Geheim op grond van art. 87 Gemeentewet en Woo art. 5.1 lid 2 sub b
Raadsvoorstel Gemeente Steenwijkerland — Grondtransactie Bedrijventerrein Noord

Besluit
1. In te stemmen met de vertrouwelijke koopsom en grondexploitatie zoals opgenomen in dit geheime voorstel;
2. De door het college opgelegde geheimhouding op grond van artikel 87 Gemeentewet te bekrachtigen in de besloten vergadering.

Financiën
De koopsom en onderhandelingsmarge zijn strikt vertrouwelijk ter bescherming van de financiële belangen van de gemeente Steenwijkerland.
`.trim();

const OPENBAAR_MET_GEHEIME_BIJLAGE_TEXT = `
Raadsvoorstel Gemeente Hoogeveen (Openbaar)
Onderwerp: Definitief Ontwerp Nieuwbouw Zwembad en Investeringskrediet

Samenvatting
Dit openbare raadsvoorstel behandelt de kaders voor de nieuwbouw van het gemeentelijke zwembad.
De gedetailleerde kostenberekening ligt als geheime bijlage (geheime investeringsraming) ter inzage bij de griffie op grond van art. 87 Gemeentewet.

Wij besluiten
1. Het Definitief Ontwerp voor de nieuwbouw van het zwembad vast te stellen;
2. De aanbestedingsstrategie met duidelijke budgetplafonds vast te stellen voor de nieuwbouw van het zwembad.

Financiën
Het totale investeringskrediet past binnen de meerjarenbegroting van de gemeente Hoogeveen en voorkomt overschrijdingen tijdens de bouw.
`.trim();

function seedAmendments(db: any): void {
  db.run(
    `INSERT INTO rk_municipalities (code, name, slug, province, population) VALUES
     ('GM0301', 'Zutphen', 'zutphen', 'Gelderland', 48500),
     ('GM0160', 'Hardenberg', 'hardenberg', 'Overijssel', 62500),
     ('GM0118', 'Hoogeveen', 'hoogeveen', 'Drenthe', 56400),
     ('GM1708', 'Steenwijkerland', 'steenwijkerland', 'Overijssel', 45000)`
  );

  db.run(
    `INSERT INTO rk_motions (
      id, municipality_code, title, summary_text, type, result,
      meeting_date, party, full_text, proposers_json, votes_summary_json,
      source_url, fetched_full_at, raw_updated_at
    ) VALUES
    (
      'rk_am_101',
      'GM0160',
      'Amendement SPUK en GALA middelen volledig naar uitvoering',
      'Verhoogt het aandeel directe uitvoering uit de SPUK GALA middelen naar 90% en schrapt SDG-verwijzing.',
      'amendment',
      'adopted',
      '2025-11-12',
      'Lokaal Belang',
      'De raad van de gemeente Hardenberg, in vergadering bijeen, besluit het ontwerpbesluit Nota Gezondheidsbeleid Wpg als volgt te wijzigen: de SPUK-middelen uit het GALA-akkoord worden voor ten minste 90% besteed aan directe uitvoering bij sportverenigingen en dorpshuizen en niet aan extra ambtelijke capaciteit.',
      '["Lokaal Belang"]',
      '{"votes_for":24,"votes_against":9,"votes_abstain":0,"parties_for":{"Lokaal Belang":10,"CDA":8,"VVD":6},"parties_against":{"PvdA":5,"GroenLinks":4}}',
      'https://raadkijker.nl/moties/rk_am_101',
      '2026-01-10T10:00:00Z',
      '2025-11-13T10:00:00Z'
    ),
    (
      'rk_am_102',
      'GM0301',
      'Amendement Budgetplafond Definitief Ontwerp Nieuwbouw Zwembad',
      'Stelt een hard budgetplafond en schrapt de verplichte 5% opslag voor circulair bouwen bij nieuwbouw zwembad.',
      'amendment',
      'adopted',
      '2025-10-08',
      'VVD',
      'Amendement bij het Definitief Ontwerp nieuwbouw zwembad: de raad besluit de verplichte reservering van 5% voor circulair en biobased bouwen te vervangen door een hard investeringsplafond zodat de zwembadtarieven voor inwoners betaalbaar blijven.',
      '["VVD"]',
      '{"votes_for":19,"votes_against":10,"votes_abstain":0,"parties_for":{"VVD":9,"CDA":10},"parties_against":{"D66":10}}',
      'https://raadkijker.nl/moties/rk_am_102',
      '2026-01-10T10:00:00Z',
      '2025-10-09T10:00:00Z'
    ),
    (
      'rk_am_103',
      'GM0301',
      'Amendement Zwembadtarieven zomerperiode vrijzwemmen na nieuwbouw zwembad',
      'Verlaagt entreeprijs vrijzwemmen met 1 euro in de zomervakantie in het nieuwe zwembad.',
      'amendment',
      'rejected',
      '2025-06-14',
      'SP',
      'De raad besluit de zwembadtarieven voor vrijzwemmen tijdens de zomervakantie na oplevering van de nieuwbouw zwembad eenmalig te verlagen met een euro per kaartje uit de algemene reserve.',
      '["SP"]',
      NULL,
      'https://raadkijker.nl/moties/rk_am_103',
      '2026-01-10T10:00:00Z',
      '2025-06-15T10:00:00Z'
    )`
  );
}

describe("Amendementen-Scanner (Anti-Hallucinatie, Geheimhouding & Cache)", () => {
  let db: any;

  beforeEach(async () => {
    const SQL = await initSqlJs();
    db = new SQL.Database();
    ensureRaadkijkerSchema(db);
    seedAmendments(db);
  });

  it("allowlists generativelanguage.googleapis.com safely in safeOutboundFetch", () => {
    expect(
      isAllowedOfficialUrl(
        "https://generativelanguage.googleapis.com/v1beta/interactions"
      )
    ).toBe(true);
    expect(isAllowedOfficialUrl("http://generativelanguage.googleapis.com/v1beta")).toBe(false);
    expect(isAllowedOfficialUrl("https://evil.example.com/v1beta")).toBe(false);
  });

  it("verifies literal quotes and rejects hallucinated amendment_id & hallucinated quotes in TypeScript", () => {
    const anatomy: ProposalAnatomy = {
      titel: "Nota Gezondheidsbeleid en Preventie 2026-2030",
      gemeente: "Steenwijkerland",
      beleidsdomein: "volksgezondheid_preventie",
      beslispunten: [
        {
          index: 1,
          letterlijke_tekst:
            "De Nota Gezondheidsbeleid 2026-2030 vast te stellen inclusief de verwijzing naar de Sustainable Development Goals (SDG's) als beleidsrichtsnoer;",
          amendabel_onderwerp: "Verwijzing naar SDG's in nota",
        },
        {
          index: 2,
          letterlijke_tekst:
            "De resterende SPUK-middelen uit het GALA-akkoord voor 40% in te zetten op ambtelijke beleidscapaciteit en 60% op directe uitvoering bij verenigingen en dorpshuizen;",
          amendabel_onderwerp: "Verdeling SPUK-middelen ambtelijk vs. uitvoering",
        },
      ],
      beleidskaders_en_instrumenten: ["Wpg", "GALA", "SPUK", "SDG"],
      draaiknoppen: ["inzet SPUK-budget op uitvoering vs. ambtelijke capaciteit"],
      zoektermen: ["SPUK", "GALA", "Gezondheidsbeleid", "ambtelijke capaciteit"],
    };

    const candidates: VerificationCandidate[] = [
      {
        id: "rk_am_101",
        title: "Amendement SPUK en GALA middelen volledig naar uitvoering",
        municipality_code: "GM0160",
        municipality_name: "Hardenberg",
        meeting_date: "2025-11-12",
        result: "adopted",
        party: "Lokaal Belang",
        source_url: "https://raadkijker.nl/moties/rk_am_101",
        full_text:
          "De raad van de gemeente Hardenberg, in vergadering bijeen, besluit het ontwerpbesluit Nota Gezondheidsbeleid Wpg als volgt te wijzigen: de SPUK-middelen uit het GALA-akkoord worden voor ten minste 90% besteed aan directe uitvoering bij sportverenigingen en dorpshuizen en niet aan extra ambtelijke capaciteit.",
        summary_text: null,
      },
      {
        id: "rk_am_103",
        title: "Amendement Zwembadtarieven zomerperiode vrijzwemmen",
        municipality_code: "GM0301",
        municipality_name: "Zutphen",
        meeting_date: "2025-06-14",
        result: "rejected",
        party: "SP",
        source_url: "https://raadkijker.nl/moties/rk_am_103",
        full_text:
          "De raad besluit de zwembadtarieven voor vrijzwemmen tijdens de zomervakantie eenmalig te verlagen met een euro per kaartje uit de algemene reserve.",
        summary_text: null,
      },
    ];

    const result = verifyJudgeEvaluations({
      anatomy,
      proposalFullText: STEENWIJKERLAND_PROPOSAL_TEXT,
      candidates,
      evaluations: [
        // 1. Valid real amendment with literal quotes
        {
          amendment_id: "rk_am_101",
          relevant: true,
          relevance_score: 92,
          target_decision_point_index: 2,
          proposal_quote: "40% in te zetten op ambtelijke beleidscapaciteit en 60% op directe uitvoering",
          amendment_quote: "ten minste 90% besteed aan directe uitvoering bij sportverenigingen en dorpshuizen",
          rationale:
            "Wijzigt direct de verdeling van SPUK/GALA-middelen van ambtelijke uren naar lokale uitvoering.",
          standpunt_alignment: "sluit_aan",
          standpunt_note: "Sluit aan bij een slanke gemeentelijke organisatie en steun aan lokale verenigingen.",
          adaptation_hint:
            "Inspiratie: verhoog in beslispunt 2 het aandeel directe uitvoering voor dorpshuizen en sportverenigingen naar 90%.",
          rejection_reason: null,
        },
        // 2. Fabricated amendment_id NOT in candidates -> MUST be rejected
        {
          amendment_id: "rk_hallucinated_999999",
          relevant: true,
          relevance_score: 96,
          target_decision_point_index: 1,
          proposal_quote: "verwijzing naar de Sustainable Development Goals",
          amendment_quote: "schrapt alle verwijzingen naar internationale agenda's",
          rationale: "Verzonnen amendement uit AI-geheugen.",
          standpunt_alignment: "sluit_aan",
          standpunt_note: "Past bij programma",
          adaptation_hint: "Schrap SDG-verwijzing",
          rejection_reason: null,
        },
        // 3. Real amendment ID, high score, BUT fabricated amendment_quote -> MUST be rejected as rejected_hallucinated_quote
        {
          amendment_id: "rk_am_103",
          relevant: true,
          relevance_score: 88,
          target_decision_point_index: 2,
          proposal_quote: "40% in te zetten op ambtelijke beleidscapaciteit en 60% op directe uitvoering",
          amendment_quote: "deze verzonnen zin staat helemaal nergens in de tekst van het amendement",
          rationale: "Onjuist citaat verzonnen door LLM.",
          standpunt_alignment: "neutraal",
          standpunt_note: "Neutraal",
          adaptation_hint: "Geen",
          rejection_reason: null,
        },
      ],
    });

    expect(result.matches).toHaveLength(1);
    expect(result.matches[0].amendment_id).toBe("rk_am_101");
    expect(result.matches[0].municipality_name).toBe("Hardenberg");
    expect(result.matches[0].target_decision_point_index).toBe(2);

    expect(result.rejectedSummary.rejectedInvalidId).toBe(1);
    expect(result.rejectedSummary.rejectedHallucinatedQuote).toBe(1);
    expect(
      result.rejectedSummary.items.some((i) => i.code === "rejected_invalid_id" && i.amendment_id === "rk_hallucinated_999999")
    ).toBe(true);
    expect(
      result.rejectedSummary.items.some((i) => i.code === "rejected_hallucinated_quote" && i.amendment_id === "rk_am_103")
    ).toBe(true);
  });

  it("filters out scores < 75 and missing target_decision_point_index to honestly return 0 results", () => {
    const anatomy: ProposalAnatomy = {
      titel: "Definitief Ontwerp Zwembad",
      gemeente: "Hoogeveen",
      beleidsdomein: "sport_accommodaties_zwembad",
      beslispunten: [
        {
          index: 1,
          letterlijke_tekst: "Het Definitief Ontwerp voor de nieuwbouw van het zwembad vast te stellen met een investeringskrediet van EUR 24.500.000;",
          amendabel_onderwerp: "Omvang investeringskrediet",
        },
      ],
      beleidskaders_en_instrumenten: ["Definitief Ontwerp", "investeringskrediet"],
      draaiknoppen: ["omvang investeringsraming"],
      zoektermen: ["nieuwbouw zwembad", "Definitief Ontwerp", "investeringskrediet"],
    };

    const candidates: VerificationCandidate[] = [
      {
        id: "rk_am_102",
        title: "Amendement Budgetplafond Definitief Ontwerp Nieuwbouw Zwembad",
        municipality_code: "GM0301",
        municipality_name: "Zutphen",
        meeting_date: "2025-10-08",
        result: "adopted",
        party: "VVD",
        source_url: "https://raadkijker.nl/moties/rk_am_102",
        full_text:
          "Amendement bij het Definitief Ontwerp nieuwbouw zwembad: de raad besluit de verplichte reservering van 5% voor circulair en biobased bouwen te vervangen door een hard investeringsplafond.",
        summary_text: null,
      },
      {
        id: "rk_am_103",
        title: "Amendement Zwembadtarieven zomerperiode vrijzwemmen",
        municipality_code: "GM0301",
        municipality_name: "Zutphen",
        meeting_date: "2025-06-14",
        result: "rejected",
        party: "SP",
        source_url: "https://raadkijker.nl/moties/rk_am_103",
        full_text:
          "De raad besluit de zwembadtarieven voor vrijzwemmen tijdens de zomervakantie eenmalig te verlagen met een euro per kaartje.",
        summary_text: null,
      },
    ];

    const result = verifyJudgeEvaluations({
      anatomy,
      proposalFullText: HOOGEVEEN_PROPOSAL_TEXT,
      candidates,
      evaluations: [
        // Score 72 (< 75) -> MUST be filtered out
        {
          amendment_id: "rk_am_102",
          relevant: true,
          relevance_score: 72,
          target_decision_point_index: 1,
          proposal_quote: "Definitief Ontwerp voor de nieuwbouw van het zwembad vast te stellen",
          amendment_quote: "verplichte reservering van 5% voor circulair en biobased bouwen te vervangen",
          rationale: "Net onder de drempel.",
          standpunt_alignment: "sluit_aan",
          standpunt_note: "Budgetdiscipline",
          adaptation_hint: "Inspiratie: voeg budgetplafond toe.",
        },
        // Score 85, relevant true, BUT target_decision_point_index === null -> MUST be filtered out
        {
          amendment_id: "rk_am_103",
          relevant: true,
          relevance_score: 85,
          target_decision_point_index: null,
          proposal_quote: "nieuwbouw van het gemeentelijke zwembad voor",
          amendment_quote: "zwembadtarieven voor vrijzwemmen tijdens de zomervakantie eenmalig te verlagen",
          rationale: "Geen concreet beslispunt gekoppeld.",
          standpunt_alignment: "neutraal",
          standpunt_note: "Neutraal",
          adaptation_hint: "Geen",
        },
      ],
    });

    expect(result.matches).toHaveLength(0);
    expect(result.rejectedSummary.rejectedLowScore).toBe(1);
    expect(result.rejectedSummary.rejectedMissingDecisionPoint).toBe(1);
  });

  it("detects confidentiality markers accurately and blocks Gemini calls until confirmedPublic is true", async () => {
    const directCheck = detectConfidentialitySignals(
      CONFIDENTIAL_DIRECT_PROPOSAL_TEXT,
      "raadsvoorstel_geheim_grondtransactie.pdf"
    );
    expect(directCheck.hasSignals).toBe(true);
    expect(directCheck.severity).toBe("high");
    expect(directCheck.isAttachmentReferenceOnly).toBe(false);

    const attachmentOnlyCheck = detectConfidentialitySignals(
      OPENBAAR_MET_GEHEIME_BIJLAGE_TEXT,
      "raadsvoorstel_zwembad_openbaar.pdf"
    );
    expect(attachmentOnlyCheck.hasSignals).toBe(true);
    expect(attachmentOnlyCheck.severity).toBe("attachment_reference");
    expect(attachmentOnlyCheck.isAttachmentReferenceOnly).toBe(true);

    let geminiCalls = 0;
    await expect(
      runAmendmentScan(
        {
          topicId: "topic-secret-1",
          sourceType: "uploaded_pdf",
          sourceFilename: "raadsvoorstel_geheim.pdf",
          proposalText: CONFIDENTIAL_DIRECT_PROPOSAL_TEXT,
          confirmedPublic: false,
        },
        {
          db,
          persist: () => {},
          geminiInvoker: async () => {
            geminiCalls += 1;
            return {};
          },
        }
      )
    ).rejects.toBeInstanceOf(ConfidentialityConfirmationRequiredError);

    // Crucial: zero Gemini calls were made when blocked by confidentiality guard
    expect(geminiCalls).toBe(0);
  });

  it("runs full Hoogeveen ('Wij besluiten') scan and serves repeated scan from SQLite SHA-256 cache with 0 extra Gemini calls", async () => {
    let geminiCalls = 0;
    const mockGemini = async (args: GeminiStructuredCallArgs) => {
      geminiCalls += 1;
      if (args.callName === "anatomy") {
        return {
          titel: "Definitief Ontwerp en Investeringskrediet Nieuwbouw Zwembad De Dolfijn",
          gemeente: "Hoogeveen",
          beleidsdomein: "sport_accommodaties_zwembad",
          beslispunten: [
            {
              index: 1,
              letterlijke_tekst:
                "Het Definitief Ontwerp voor de nieuwbouw van het zwembad vast te stellen met een investeringskrediet van EUR 24.500.000;",
              amendabel_onderwerp: "Omvang investeringskrediet zwembad",
            },
            {
              index: 2,
              letterlijke_tekst:
                "Een budget van 5% binnen de investeringsraming te reserveren voor circulair en biobased bouwen bij de aanbesteding;",
              amendabel_onderwerp: "5% budget circulair en biobased bouwen",
            },
          ],
          beleidskaders_en_instrumenten: [
            "Definitief Ontwerp",
            "investeringskrediet",
            "circulair bouwen",
            "biobased bouwen",
          ],
          draaiknoppen: [
            "5% budget voor circulair/biobased bouwen",
            "omvang investeringsraming en budgetplafond",
          ],
          zoektermen: [
            "nieuwbouw zwembad",
            "Definitief Ontwerp",
            "circulair bouwen",
            "biobased bouwen",
            "beleid", // banned generic term -> should be stripped by sanitizeSearchTerms
          ],
        };
      }

      // Judge call (Call 2)
      return {
        evaluations: [
          {
            amendment_id: "rk_am_102",
            relevant: true,
            relevance_score: 94,
            target_decision_point_index: 2,
            proposal_quote: "5% binnen de investeringsraming te reserveren voor circulair en biobased bouwen",
            amendment_quote:
              "verplichte reservering van 5% voor circulair en biobased bouwen te vervangen door een hard investeringsplafond",
            rationale:
              "Grijpt direct in op de voorgestelde 5% reservering voor circulair/biobased bouwen en zet er een hard budgetplafond voor in de plaats.",
            standpunt_alignment: "sluit_aan",
            standpunt_note: "Sluit aan bij verantwoordelijke financiën en strikte budgetplafonds op grote projecten.",
            adaptation_hint:
              "Inspiratie: stel bij beslispunt 2 een amendement voor dat de 5% circulair/biobased-opslag schrapt ten gunste van een hard budgetplafond.",
            rejection_reason: null,
          },
          {
            amendment_id: "rk_am_103",
            relevant: false,
            relevance_score: 25,
            target_decision_point_index: null,
            proposal_quote: "nieuwbouw van het gemeentelijke zwembad",
            amendment_quote: "zwembadtarieven voor vrijzwemmen tijdens de zomervakantie",
            rationale: "Alleen oppervlakkige trefwoordoverlap op zwembad.",
            standpunt_alignment: "neutraal",
            standpunt_note: "Niet relevant voor dit voorstel.",
            adaptation_hint: "",
            rejection_reason:
              "Gaat over zomertarieven voor vrijzwemmen, niet over het Definitief Ontwerp of investeringskrediet.",
          },
        ],
      };
    };

    const pdfBuf = Buffer.from("%PDF-1.4\n" + HOOGEVEEN_PROPOSAL_TEXT, "utf-8");

    // 1st scan: executes Call 1 + Call 2 (exact 2 Gemini calls)
    const first = await runAmendmentScan(
      {
        topicId: "hoogeveen-zwembad-1",
        sourceType: "uploaded_pdf",
        sourceFilename: "hoogeveen_zwembad_do.pdf",
        proposalText: HOOGEVEEN_PROPOSAL_TEXT,
        pdfBuffer: pdfBuf,
        confirmedPublic: false,
      },
      {
        db,
        persist: () => {},
        geminiInvoker: mockGemini,
      }
    );

    expect(geminiCalls).toBe(2);
    expect(first.status).toBe("completed");
    expect(first.fromCache).toBeUndefined();
    expect(first.queriesUsed).not.toContain("beleid");
    expect(first.matches).toHaveLength(1);
    expect(first.matches[0].amendment_id).toBe("rk_am_102");
    expect(first.matches[0].target_decision_point_index).toBe(2);
    expect(first.rejectedSummary?.rejectedByJudge).toBe(1);

    // 2nd scan with exact same PDF buffer + topicId -> served directly from SQLite cache (0 extra Gemini calls!)
    const cached = await runAmendmentScan(
      {
        topicId: "hoogeveen-zwembad-1",
        sourceType: "uploaded_pdf",
        sourceFilename: "hoogeveen_zwembad_do.pdf",
        proposalText: HOOGEVEEN_PROPOSAL_TEXT,
        pdfBuffer: pdfBuf,
        confirmedPublic: false,
      },
      {
        db,
        persist: () => {},
        geminiInvoker: mockGemini,
      }
    );

    expect(geminiCalls).toBe(2); // Still 2 -> cache hit!
    expect(cached.fromCache).toBe(true);
    expect(cached.id).toBe(first.id);
    expect(cached.matches).toHaveLength(1);
  });

  it("stops cleanly before Gemini Call 2 when 0 lexical candidates match and rejects unreadable scans (< 300 chars)", async () => {
    await expect(
      runAmendmentScan(
        {
          topicId: "topic-short",
          sourceType: "uploaded_pdf",
          sourceFilename: "gescand_zonder_ocr.pdf",
          proposalText: "Korte tekst zonder OCR.",
        },
        { db, persist: () => {} }
      )
    ).rejects.toBeInstanceOf(InsufficientProposalTextError);

    let geminiCalls = 0;
    const unrelatedProposal = `
Raadsvoorstel Gemeente Steenwijkerland
Onderwerp: Havenverordening Binnenvaart en Ligplaatsvergunningen Plezierscheepvaart 2026
Besluit
1. De Havenverordening Binnenvaart en Ligplaatsvergunningen 2026 vast te stellen met maximale afmetingen voor plezierscheepvaart in de passantenkom;
2. Het college op te dragen het liggeldregister digitaal te actualiseren voor seizoensgebonden ligplaatshouders langs de kademuren.
Argumenten
Want de druk op de passantenkom is de afgelopen seizoenen toegenomen en vraagt om duidelijke regels voor ligplaatsvergunningen en walstroomaansluitingen.
    `.trim();

    const scan = await runAmendmentScan(
      {
        topicId: "topic-haven-1",
        sourceType: "topic_document",
        sourceFilename: "havenverordening.pdf",
        proposalText: unrelatedProposal,
      },
      {
        db,
        persist: () => {},
        raadkijkerApiKey: "", // no live API fallback
        geminiInvoker: async (args) => {
          geminiCalls += 1;
          expect(args.callName).toBe("anatomy");
          return {
            titel: "Havenverordening Binnenvaart en Ligplaatsvergunningen",
            gemeente: "Steenwijkerland",
            beleidsdomein: "water_recreatie_haven",
            beslispunten: [
              {
                index: 1,
                letterlijke_tekst: "De Havenverordening Binnenvaart en Ligplaatsvergunningen 2026 vast te stellen",
                amendabel_onderwerp: "Afmetingen plezierscheepvaart",
              },
            ],
            beleidskaders_en_instrumenten: ["Havenverordening", "ligplaatsvergunning", "walstroom"],
            draaiknoppen: ["maximale afmetingen passantenkom"],
            zoektermen: ["Havenverordening", "ligplaatsvergunningen", "walstroom", "passantenkom"],
          };
        },
      }
    );

    // Must stop after Call 1 without calling Gemini Call 2!
    expect(geminiCalls).toBe(1);
    expect(scan.status).toBe("completed");
    expect(scan.matches).toHaveLength(0);
    expect(scan.candidatesScanned).toBe(0);
  });

  it("verifyQuoteInSourceText tolerates minor punctuation/casing changes but rejects invented text", () => {
    const source = "De raad besluit de SPUK-middelen uit het GALA-akkoord voor 90% in te zetten op directe uitvoering.";
    expect(
      verifyQuoteInSourceText("SPUK middelen uit het GALA akkoord voor 90% in te zetten", source)
    ).toBe(true);
    expect(
      verifyQuoteInSourceText("volledig verzonnen citaat dat nergens voorkomt", source)
    ).toBe(false);
    expect(verifyQuoteInSourceText("SPUK", source)).toBe(false); // too short (< 3 tokens)
  });

  it("prioritizes dedicated free-tier Gemini keys over GEMINI_API_KEY and formats HTTP 402 clearly", () => {
    expect(normalizeGeminiApiKey(' "AIza-free-key-123" \r\n')).toBe("AIza-free-key-123");

    expect(
      resolveAmendmentScannerGeminiApiKey(undefined, {
        GEMINI_API_KEY: "paid-key",
        GEMINI_FREE_API_KEY: "free-key",
        GEMINI_AMENDMENT_API_KEY: "amendment-free-key",
      })
    ).toEqual({ apiKey: "amendment-free-key", source: "GEMINI_AMENDMENT_API_KEY" });

    expect(
      resolveAmendmentScannerGeminiApiKey(undefined, {
        GEMINI_API_KEY: "paid-key",
        GEMINI_FREE_API_KEY: "'free-key'",
      })
    ).toEqual({ apiKey: "free-key", source: "GEMINI_FREE_API_KEY" });

    expect(
      resolveAmendmentScannerGeminiApiKey(undefined, {
        GEMINI_API_KEY: "default-key",
      })
    ).toEqual({ apiKey: "default-key", source: "GEMINI_API_KEY" });

    const err402 = formatGeminiHttpError(
      402,
      '{"error":{"code":402,"message":"Your prepayment credits are depleted."}}',
      "GEMINI_API_KEY"
    );
    expect(err402).toContain("HTTP 402");
    expect(err402).toContain("GEMINI_FREE_API_KEY");
    expect(err402).toContain("aistudio.google.com/apikey");

    expect(DEFAULT_GEMINI_AMENDMENT_MODEL).toBe("gemini-3.5-flash-lite");
    expect(normalizeGeminiModelName("gemini-2.5-flash")).toBe("gemini-3.5-flash-lite");
    expect(normalizeGeminiModelName("models/gemini-2.5-flash")).toBe("gemini-3.5-flash-lite");
    expect(normalizeGeminiModelName("gemini-2.0-flash")).toBe("gemini-3.5-flash-lite");
    expect(normalizeGeminiModelName("")).toBe("gemini-3.5-flash-lite");
    expect(normalizeGeminiModelName("gemini-4-hydrogen")).toBe("gemini-4-hydrogen");

    const err404 = formatGeminiHttpError(
      404,
      '{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users."}}',
      "GEMINI_FREE_API_KEY"
    );
    expect(err404).toContain("HTTP 404");
    expect(err404).toContain("gemini-3.5-flash-lite");
  });
});
