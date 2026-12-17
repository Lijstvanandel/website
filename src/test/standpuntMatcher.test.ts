import { describe, expect, it } from "vitest";
import {
  enrichTopicWithStandpunten,
  hasExactPhrase,
  isProceduralAgendaItem,
  matchOtherPartiesForDocument,
  matchOtherPartiesForTopic,
  matchStandpuntenForDocument,
  matchStandpuntenForTopic,
  passesStandpointDomainGuard,
} from "../lib/standpuntMatcher.js";
import { OTHER_PARTIES_MANIFESTOS } from "../data/otherPartiesPrograms.js";
import type { CouncilAgendaTopic, CouncilDocument } from "../types/council.js";

function makeNwoTopic(): CouncilAgendaTopic {
  const docs: CouncilDocument[] = [
    {
      id: "doc_1",
      title: "2026_RAAD_00062 SOK en UP Gebiedsgerichte Aanpak Prioritair Gebied NW-Overijssel (87 KB)",
      url: "https://example.org/doc1.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_2",
      title: "Oplegger SOK en bijbehorend UP voor PS GRn en AB (231 KB)",
      url: "https://example.org/doc2.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_3",
      title: "SOK Gebiedsgerichte aanpak NWO (206 KB)",
      url: "https://example.org/doc3.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_4",
      title: "Uitvoeringsprogramma Noordwest Overijssel conceptversie 85 procent (1 MB)",
      url: "https://example.org/doc4.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_5",
      title: "NIEUW - Amendement D66 - Aanpak Prioritair Gebied NW-Overijssel (77 KB)",
      url: "https://example.org/doc5.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_6",
      title: "NIEUW - Amendement CU STEM LvA - prioritair gebied (111 KB)",
      url: "https://example.org/doc6.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_7",
      title: "NIEUW - Amendement CPB BGL VVD CDA Borging toekomstperspectief agrarische sector en vitaal platteland",
      url: "https://example.org/doc7.pdf",
      fileType: "PDF",
    },
    {
      id: "doc_8",
      title: "NIEUW- Inspraak bijdrage actiegroep Giethoorn (2 MB)",
      url: "https://example.org/doc8.pdf",
      fileType: "PDF",
    },
  ];

  return {
    id: "topic_nwo_test",
    meetingId: "meeting_test",
    meetingTitle: "Gemeenteraad 15 december 2026",
    meetingDate: "2026-12-15",
    meetingDateDisplay: "15 december 2026",
    agendaNumber: "5.2",
    title: "SOK en UP voor Gebiedsgerichte Aanpak Prioritair Gebied NW-Overijssel",
    description:
      "Voorstel over deelname aan de Samenwerkingsovereenkomst (SOK) en het Uitvoeringsprogramma (UP) voor het Prioritair Gebied Noordwest-Overijssel (stikstof, natuurherstel en toekomstperspectief landbouw).",
    category: "Vitaal Platteland",
    documents: docs,
  };
}

function makeSimpleTopic(title: string, description = "", documents: CouncilDocument[] = []): CouncilAgendaTopic {
  return {
    id: `topic_${title.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40)}`,
    meetingId: "meeting_test",
    meetingTitle: "Gemeenteraad Steenwijkerland",
    meetingDate: "2026-12-15",
    meetingDateDisplay: "15 december 2026",
    agendaNumber: "1",
    title,
    description,
    documents,
  };
}

describe("standpuntMatcher precision & anti-false-positive regression suite", () => {
  it("enforces Unicode word boundaries in hasExactPhrase", () => {
    expect(hasExactPhrase("Gebiedsgerichte aanpak NWO", "gericht")).toBe(false);
    expect(hasExactPhrase("Ombudsfunctionaris Steenwijkerland", "steenwijk")).toBe(false);
    expect(hasExactPhrase("Transportverdeelstation Zuidveen", "station")).toBe(false);
    expect(hasExactPhrase("Invoering gericht cameratoezicht bij station Steenwijk", "gericht")).toBe(true);
    expect(hasExactPhrase("Invoering gericht cameratoezicht bij station Steenwijk", "steenwijk")).toBe(true);
    expect(hasExactPhrase("Invoering gericht cameratoezicht bij station Steenwijk", "station")).toBe(true);
  });

  it("never hangs H3.4 (asielzoekers) or H2.3 (cameratoezicht) onto NWO Prioritair Gebied topic or any of its 8 documents", () => {
    const topic = makeNwoTopic();
    const enriched = enrichTopicWithStandpunten(topic, {
      otherPartiesManifestos: OTHER_PARTIES_MANIFESTOS,
      forceRefreshStandpunten: true,
      forceRefreshOtherParties: true,
    });

    const topicKeys = (enriched.matchedStandpunten || []).map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(topicKeys).not.toContain("H3.4");
    expect(topicKeys).not.toContain("H2.3");
    expect(topicKeys).toContain("H9.7"); // Sterke boeren en agrarische sector
    expect(topicKeys).toContain("H1.7"); // Lokaal zeggenschap in regionale samenwerking

    for (const doc of enriched.documents || []) {
      const docKeys = (doc.matchedStandpunten || []).map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
      expect(docKeys, `Document "${doc.title}" should not match H3.4`).not.toContain("H3.4");
      expect(docKeys, `Document "${doc.title}" should not match H2.3`).not.toContain("H2.3");
    }

    // D66 amendment must NOT trigger H3.4 or H2.3
    const d66Doc = (enriched.documents || []).find((d) => d.title.includes("Amendement D66"))!;
    const d66Keys = (d66Doc.matchedStandpunten || []).map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(d66Keys).not.toContain("H3.4");
    expect(d66Keys).not.toContain("H2.3");

    // CPB/BGL/VVD/CDA agrarische sector amendment MUST match H9.7
    const agroDoc = (enriched.documents || []).find((d) => d.title.includes("agrarische sector"))!;
    const agroKeys = (agroDoc.matchedStandpunten || []).map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(agroKeys).toContain("H9.7");

    // Inspraak bijdrage actiegroep Giethoorn MUST match H1.3 (burgerparticipatie) and NEVER BGL mobility/parking
    const inspraakDoc = (enriched.documents || []).find((d) => d.title.includes("actiegroep Giethoorn"))!;
    const inspraakKeys = (inspraakDoc.matchedStandpunten || []).map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(inspraakKeys).toContain("H1.3");
    expect(inspraakKeys).not.toContain("H3.4");
    expect(inspraakKeys).not.toContain("H2.3");

    const inspraakOtherParties = matchOtherPartiesForDocument(inspraakDoc, enriched, OTHER_PARTIES_MANIFESTOS);
    const bglOnInspraak = inspraakOtherParties.find((p) => p.partyId === "BGL");
    expect(bglOnInspraak?.stance).toBe("geen_standpunt");
    expect(bglOnInspraak?.chapterOrSection || "").not.toMatch(/Verkeer/i);
  });

  it("blocks known Steenwijkerland DB false positives on unrelated proposals", () => {
    // 1. Benoeming ombudsfunctionaris Steenwijkerland -> NEVER H4.13 (NS station Steenwijk)
    const ombuds = makeSimpleTopic("Benoeming ombudsfunctionaris Steenwijkerland");
    const ombudsKeys = matchStandpuntenForTopic(ombuds).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(ombudsKeys).not.toContain("H4.13");
    expect(ombudsKeys).not.toContain("H3.4");

    // 2. Transportverdeelstation Zuidveen -> NEVER H4.13 (NS station) and NEVER H5.15 (openbaar vervoer)
    const stationZuidveen = makeSimpleTopic("Bestemmingsplan Transportverdeelstation Zuidveen");
    const zuidveenKeys = matchStandpuntenForTopic(stationZuidveen).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(zuidveenKeys).not.toContain("H4.13");
    expect(zuidveenKeys).not.toContain("H5.15");

    // 3. Controleprotocol 2026 - 2029 -> NEVER H10.9 (Slimme technologie); DOES match H1.4 / H1.12
    const controle = makeSimpleTopic("Controleprotocol 2026 - 2029");
    const controleKeys = matchStandpuntenForTopic(controle).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(controleKeys).not.toContain("H10.9");
    expect(controleKeys.some((k) => k === "H1.4" || k === "H1.12")).toBe(true);

    // 4. Beleidskader Onderwijsachterstandenbeleid 2027-2030 -> NEVER H1.8, H1.9, or H8.9
    const onderwijs = makeSimpleTopic("Beleidskader Onderwijsachterstandenbeleid 2027-2030");
    const onderwijsKeys = matchStandpuntenForTopic(onderwijs).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(onderwijsKeys).not.toContain("H1.8");
    expect(onderwijsKeys).not.toContain("H1.9");
    expect(onderwijsKeys).not.toContain("H8.9");

    // 5. Motie vreemd D66 PRO - Samen voor vrouwenveiligheid -> NEVER H10.7 (datagebruik); DOES match H2.2
    const vrouwen = makeSimpleTopic("Motie vreemd D66 PRO - Samen voor vrouwenveiligheid");
    const vrouwenKeys = matchStandpuntenForTopic(vrouwen).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(vrouwenKeys).not.toContain("H10.7");
    expect(vrouwenKeys).toContain("H2.2");
  });

  it("returns 0 standpoints and geen_standpunt for purely procedural agenda items", () => {
    for (const title of ["1. Opening", "3. Ingekomen stukken", "4. Vaststellen agenda", "12. Sluiting"]) {
      expect(isProceduralAgendaItem(title)).toBe(true);
      const topic = makeSimpleTopic(title);
      const result = matchStandpuntenForTopic(topic);
      expect(result.matched).toHaveLength(0);
      const others = matchOtherPartiesForTopic(topic, OTHER_PARTIES_MANIFESTOS);
      expect(others.every((o) => o.stance === "geen_standpunt")).toBe(true);
    }
  });

  it("accurately matches genuine Steenwijkerland policy proposals (positive precision checks)", () => {
    // Genuine AZC proposal -> H3.1 / H3.2
    const azc = makeSimpleTopic("Verlenging opvanglocatie AZC Broekslagen Steenwijk");
    const azcKeys = matchStandpuntenForTopic(azc).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(azcKeys.some((k) => k === "H3.1" || k === "H3.2")).toBe(true);

    // Genuine camera proposal -> H2.3
    const camera = makeSimpleTopic("Invoering gericht cameratoezicht stationsgebied Steenwijk");
    const cameraKeys = matchStandpuntenForTopic(camera).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(cameraKeys).toContain("H2.3");

    // Genuine Randweg Blokzijl -> H6.1 + BGL/VVD/CDA mobility
    const randweg = makeSimpleTopic("Tracékeuze Randweg Blokzijl en verkeersveiligheid N333");
    const randwegKeys = matchStandpuntenForTopic(randweg).matched.map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);
    expect(randwegKeys).toContain("H6.1");
    const randwegOthers = matchOtherPartiesForTopic(randweg, OTHER_PARTIES_MANIFESTOS);
    expect(randwegOthers.find((p) => p.partyId === "BGL")?.stance).toBe("positief");
    expect(randwegOthers.find((p) => p.partyId === "VVD")?.stance).toBe("positief");
    expect(randwegOthers.find((p) => p.partyId === "CDA")?.stance).toBe("positief");

    // Genuine wind turbines -> H9.2 (negatief)
    const wind = makeSimpleTopic("Zoekgebied windturbines Steenwijkerland en windenergie");
    const windMatches = matchStandpuntenForTopic(wind).matched;
    const h92 = windMatches.find((m) => m.hoofdstukNr === 9 && m.standpuntNr === 2);
    expect(h92).toBeDefined();
    expect(h92?.stance).toBe("negatief");
  });

  it("heals legacy noisy auto-matches while strictly preserving manuallyAdjusted edits", () => {
    const topic: CouncilAgendaTopic = {
      ...makeNwoTopic(),
      matchedStandpunten: [
        {
          id: "dyn_h3_s4_topic_nwo_test",
          hoofdstukNr: 3,
          hoofdstukTitel: "Asiel en integratie",
          standpuntNr: 4,
          standpuntTitel: "Aanpak van overlast door asielzoekers",
          standpuntText: "...",
          stance: "negatief",
          explanation: "Lijst van Andel toetst dit raadsvoorstel aan Hoofdstuk 3.",
          relevanceScore: 55,
          matchedKeywords: ["aanpak"],
          manuallyAdjusted: false,
        },
        {
          id: "dyn_h2_s3_topic_nwo_test",
          hoofdstukNr: 2,
          hoofdstukTitel: "Veiligheid",
          standpuntNr: 3,
          standpuntTitel: "Gericht cameratoezicht",
          standpuntText: "...",
          stance: "genuanceerd",
          explanation: "Lijst van Andel toetst dit raadsvoorstel aan Hoofdstuk 2.",
          relevanceScore: 52,
          matchedKeywords: ["gericht"],
          manuallyAdjusted: false,
        },
        {
          id: "manual_custom_1",
          hoofdstukNr: 1,
          hoofdstukTitel: "Lokaal en daadkrachtig bestuur",
          standpuntNr: 1,
          standpuntTitel: "Handmatig behouden standpunt",
          standpuntText: "Handmatige toelichting",
          stance: "genuanceerd",
          explanation: "Handmatig door fractielid toegevoegd.",
          relevanceScore: 95,
          matchedKeywords: ["handmatig"],
          manuallyAdjusted: true,
          adjustedBy: "Fractievoorzitter",
        },
      ],
    };

    const healed = enrichTopicWithStandpunten(topic, {
      otherPartiesManifestos: OTHER_PARTIES_MANIFESTOS,
    });
    const keys = (healed.matchedStandpunten || []).map((m) => `H${m.hoofdstukNr}.${m.standpuntNr}`);

    expect(keys).not.toContain("H3.4");
    expect(keys).not.toContain("H2.3");
    expect(keys).toContain("H1.1");
    expect(healed.matchedStandpunten?.find((m) => m.id === "manual_custom_1")?.manuallyAdjusted).toBe(true);
    expect(keys).toContain("H9.7");
  });

  it("enforces domain guards in passesStandpointDomainGuard and matchStandpuntenForDocument", () => {
    expect(passesStandpointDomainGuard(3, 4, "SOK Gebiedsgerichte aanpak NWO")).toBe(false);
    expect(passesStandpointDomainGuard(3, 4, "Overlast rond AZC asielzoekers")).toBe(true);
    expect(passesStandpointDomainGuard(2, 3, "SOK Gebiedsgerichte aanpak NWO")).toBe(false);
    expect(passesStandpointDomainGuard(2, 3, "Invoering cameratoezicht binnenstad")).toBe(true);
    expect(passesStandpointDomainGuard(4, 13, "Benoeming ombudsfunctionaris Steenwijkerland")).toBe(false);
    expect(passesStandpointDomainGuard(4, 13, "Herinrichting NS station Steenwijk")).toBe(true);

    const bogusTopic = makeNwoTopic();
    const docMatches = matchStandpuntenForDocument(
      {
        id: "d_d66",
        title: "NIEUW - Amendement D66 - Aanpak Prioritair Gebied NW-Overijssel (77 KB)",
        url: "https://example.org/d66.pdf",
        fileType: "PDF",
      },
      [
        {
          id: "fake_h3_4",
          hoofdstukNr: 3,
          hoofdstukTitel: "Asiel",
          standpuntNr: 4,
          standpuntTitel: "Aanpak van overlast door asielzoekers",
          standpuntText: "...",
          stance: "negatief",
          explanation: "...",
          relevanceScore: 70,
          matchedKeywords: ["aanpak"],
        },
      ],
      bogusTopic
    );
    expect(docMatches).toHaveLength(0);
  });
});
