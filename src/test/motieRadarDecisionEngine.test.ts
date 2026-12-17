import { beforeAll, describe, expect, it } from "vitest";
import initSqlJs from "sql.js";
import { ensureRaadkijkerSchema } from "../server/sqliteDatabase.js";
import {
  classifyPartyBlock,
  evaluateGate2Support,
  evaluateGate4DirectionAndThemes,
  getMotieRadarConfig,
  getRadarClusterDetail,
  matchLocalPartyOverlaps,
  queryRadarClusters,
  recomputeMotieRadarClusters,
  saveMotieRadarConfig,
} from "../server/motieRadarDecisionEngine.js";
import {
  draftSteenwijkerlandMotion,
  FreeLlmNotConfiguredError,
  isFreeLlmConfigured,
} from "../server/optionalFreeLlmService.js";
import { OTHER_PARTIES_MANIFESTOS } from "../data/otherPartiesPrograms.js";

let SQL: any;

beforeAll(async () => {
  SQL = await initSqlJs();
});

function createIsolatedDb() {
  const db = new SQL.Database();
  ensureRaadkijkerSchema(db);
  return db;
}

function insertMunicipality(
  db: any,
  m: { code: string; name: string; slug: string; province: string; population: number }
) {
  db.run(
    "INSERT INTO rk_municipalities (code, name, slug, province, population) VALUES (?, ?, ?, ?, ?)",
    [m.code, m.name, m.slug, m.province, m.population]
  );
}

function insertMotion(
  db: any,
  m: {
    id: string;
    municipalityCode: string;
    title: string;
    summaryText?: string | null;
    type?: string;
    result?: string;
    meetingDate: string;
    party?: string;
    votesSummary?: any | null;
  }
) {
  db.run(
    `INSERT INTO rk_motions (
      id, municipality_code, title, summary_text, type, result,
      meeting_date, party, full_text, proposers_json, votes_summary_json,
      source_url, fetched_full_at, raw_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, ?)`,
    [
      m.id,
      m.municipalityCode,
      m.title,
      m.summaryText ?? null,
      m.type ?? "motie",
      m.result ?? "aangenomen",
      m.meetingDate,
      m.party ?? "Lokale Partij",
      m.votesSummary ? JSON.stringify(m.votesSummary) : null,
      `https://raadkijker.nl/moties/${m.id}`,
      "2026-03-01T10:00:00Z",
    ]
  );
}

const BROAD_VOTES_LEFT_RIGHT = {
  votes_for: 22,
  votes_against: 2,
  votes_abstain: 0,
  parties_for: {
    "GroenLinks-PvdA": 6,
    VVD: 5,
    CDA: 4,
    "Gemeentebelangen": 7,
  },
  parties_against: {
    D66: 2,
  },
};

describe("Motie-Radar 5-Poorts Beslisboom (Fase 2)", () => {
  // --------------------------------------------------------------------------
  // 1. RICHTINGSGEVOELIGE VETO'S (POORT 4)
  // --------------------------------------------------------------------------
  describe("Poort 4 — Richtingsgevoelige veto's & 3-uitkomsten beslisregel", () => {
    it("sluit 'Motie invoeren diftar per kilo' uit als veto", () => {
      const res = evaluateGate4DirectionAndThemes({
        title: "Motie invoeren diftar per kilo",
        combinedText: "Motie invoeren diftar per kilo voor restafval in de gemeente",
      });
      expect(res.directionStatus).toBe("veto");
      expect(res.excluded).toBe(true);
      expect(res.matchedVetoTopics).toContain("diftar");
      expect(res.programMatchScore).toBe(0);
    });

    it("beoordeelt 'Motie afschaffen diftar' als positief (sluit aan bij partijlijn)", () => {
      const res = evaluateGate4DirectionAndThemes({
        title: "Motie afschaffen diftar",
        combinedText: "Motie afschaffen diftar en betaalbare afvalstoffenheffing voor inwoners",
      });
      expect(res.directionStatus).toBe("positief");
      expect(res.excluded).toBe(false);
      expect(res.matchedVetoTopics).toContain("diftar");
      expect(res.programMatchScore).toBeGreaterThan(20);
    });

    it("markeert kale titel 'Motie diftar' zonder richtingswoord als richting_onduidelijk met lagere score", () => {
      const bare = evaluateGate4DirectionAndThemes({
        title: "Motie diftar",
        combinedText: "Motie diftar evaluatie afvalbeleid",
      });
      const positive = evaluateGate4DirectionAndThemes({
        title: "Motie afschaffen diftar",
        combinedText: "Motie afschaffen diftar evaluatie afvalbeleid",
      });

      expect(bare.directionStatus).toBe("richting_onduidelijk");
      expect(bare.excluded).toBe(false);
      expect(bare.matchedVetoTopics).toContain("diftar");
      expect(bare.programMatchScore).toBeLessThan(positive.programMatchScore);
      expect(bare.reason.toLowerCase()).toContain("richting onduidelijk");
    });

    it("behandelt negatie vóór invoeren ('niet invoeren verplichte warmtepomp') correct als positief i.p.v. veto", () => {
      const res = evaluateGate4DirectionAndThemes({
        title: "Motie niet invoeren verplichte warmtepomp voor bestaande woningen",
        combinedText:
          "Motie niet invoeren verplichte warmtepomp en stoppen met van het gas af dwang",
      });
      expect(res.directionStatus).toBe("positief");
      expect(res.excluded).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 2. AANGESCHERPTE RAADSBREEDTE-BLOKBEREKENING (POORT 2)
  // --------------------------------------------------------------------------
  describe("Poort 2 — Aangescherpte raadsbrede steun & partijblokken", () => {
    it("classificeert partijen correct in de 4 blokken", () => {
      expect(classifyPartyBlock("GroenLinks-PvdA")).toBe("links_progressief");
      expect(classifyPartyBlock("SP")).toBe("links_progressief");
      expect(classifyPartyBlock("CDA")).toBe("midden_christelijk");
      expect(classifyPartyBlock("ChristenUnie")).toBe("midden_christelijk");
      expect(classifyPartyBlock("VVD")).toBe("rechts_liberaal_conservatief");
      expect(classifyPartyBlock("BBB")).toBe("rechts_liberaal_conservatief");
      expect(classifyPartyBlock("SGP")).toBe("rechts_liberaal_conservatief");
      expect(classifyPartyBlock("Gemeentebelangen Steenwijkerland")).toBe("lokaal");
    });

    it("laat motie met links + rechts brug en >=80% voor slagen", () => {
      const res = evaluateGate2Support({
        title: "Behoud fysiek loket",
        summary_text: null,
        result: "aangenomen",
        votes_summary_json: JSON.stringify({
          votes_for: 20,
          votes_against: 4,
          votes_abstain: 0,
          parties_for: { "GroenLinks-PvdA": 10, VVD: 10 },
          parties_against: { D66: 4 },
        }),
      });
      expect(res.passed).toBe(true);
      expect(res.hasLeftRightBridge).toBe(true);
      expect(res.supportPct).toBeCloseTo(83.3, 1);
      expect(res.breadthScore).toBeGreaterThanOrEqual(18);
    });

    it("blokkeert '1 lokale partij + VVD' bij 55% én zelfs bij 84% zonder links-rechts brug of >=3 fracties", () => {
      const res55 = evaluateGate2Support({
        title: "Lokale regeling",
        summary_text: null,
        result: "aangenomen",
        votes_summary_json: JSON.stringify({
          votes_for: 11,
          votes_against: 9,
          votes_abstain: 0,
          parties_for: { "Lokaal Belang": 6, VVD: 5 },
          parties_against: { PvdA: 5, CDA: 4 },
        }),
      });
      expect(res55.passed).toBe(false);

      const res84TwoFactions = evaluateGate2Support({
        title: "Lokale regeling zonder links en maar 2 fracties",
        summary_text: null,
        result: "aangenomen",
        votes_summary_json: JSON.stringify({
          votes_for: 21,
          votes_against: 4,
          votes_abstain: 0,
          parties_for: { "Lokaal Belang": 14, VVD: 7 },
          parties_against: { PvdA: 4 },
        }),
      });
      expect(res84TwoFactions.passed).toBe(false);
    });

    it("laat >=3 fracties uit >=2 blokken met >=85% voor slagen zonder links-rechts paar", () => {
      const res = evaluateGate2Support({
        title: "Verkeersveiligheid schoolroutes",
        summary_text: null,
        result: "aangenomen",
        votes_summary_json: JSON.stringify({
          votes_for: 22,
          votes_against: 3,
          votes_abstain: 0,
          parties_for: { CDA: 8, ChristenUnie: 6, "Dorpsbelang": 8 },
          parties_against: { VVD: 3 },
        }),
      });
      expect(res.passed).toBe(true);
      expect(res.meetsMultiFactionBroadRule).toBe(true);
      expect(res.supportPct).toBe(88);
    });

    it("past tekstuele fallback toe bij ontbrekende stemdata + 'unaniem' met lagere zekerheidsscore", () => {
      const verified = evaluateGate2Support({
        title: "Behoud buurtbus",
        summary_text: null,
        result: "aangenomen",
        votes_summary_json: JSON.stringify(BROAD_VOTES_LEFT_RIGHT),
      });

      const fallback = evaluateGate2Support({
        title: "Behoud buurtbus in buitengebied (unaniem gesteund)",
        summary_text: "Raadsbreed aangenomen motie",
        result: "aangenomen",
        votes_summary_json: null,
      });

      const missingWithoutCue = evaluateGate2Support({
        title: "Behoud buurtbus in buitengebied",
        summary_text: null,
        result: "aangenomen",
        votes_summary_json: null,
      });

      expect(fallback.passed).toBe(true);
      expect(fallback.supportSource).toBe("textual_fallback");
      expect(fallback.fallbackLabel).toBe("Stemdata ontbreekt — tekstueel raadsbreed");
      expect(fallback.breadthScore).toBeLessThan(verified.breadthScore);
      expect(missingWithoutCue.passed).toBe(false);
    });
  });

  // --------------------------------------------------------------------------
  // 3. VOLLEDIGE PIPELINE: WORKER THREAD + INVERTED INDEX + POORT 3, 4, 5
  // --------------------------------------------------------------------------
  describe("End-to-end 5-Poorts Engine (Worker Thread + Inverted Index + Poort 5 + Coalitie-overlap)", () => {
    it("clustert >=3 gemeenten in Worker Thread, past veto/richting/Steenwijkerland-check en lokale fractie-overlap toe", async () => {
      const db = createIsolatedDb();
      const fixedNow = Date.parse("2026-04-01T12:00:00Z");

      // Doelgemeente Steenwijkerland + 6 vergelijkbare Nederlandse gemeenten
      insertMunicipality(db, { code: "GM1708", name: "Steenwijkerland", slug: "steenwijkerland", province: "Overijssel", population: 45500 });
      insertMunicipality(db, { code: "GM0118", name: "Hoogeveen", slug: "hoogeveen", province: "Drenthe", population: 56000 });
      insertMunicipality(db, { code: "GM0164", name: "Hengelo", slug: "hengelo", province: "Overijssel", population: 81000 });
      insertMunicipality(db, { code: "GM0173", name: "Oldenzaal", slug: "oldenzaal", province: "Overijssel", population: 31800 });
      insertMunicipality(db, { code: "GM0098", name: "Weststellingwerf", slug: "weststellingwerf", province: "Friesland", population: 26500 });
      insertMunicipality(db, { code: "GM0166", name: "Kampen", slug: "kampen", province: "Overijssel", population: 55800 });
      insertMunicipality(db, { code: "GM0114", name: "Emmen", slug: "emmen", province: "Drenthe", population: 109000 });

      // Cluster A (4 gemeenten): Brug-thema Toegankelijkheid & fysiek loket / contant geld -> NIEUW in Steenwijkerland
      insertMotion(db, {
        id: "m_loket_1",
        municipalityCode: "GM0118",
        title: "Motie behoud fysiek loket en contant geld betalen bij gemeentehuis",
        summaryText: "Geen digitaliseringsdwang; inwoners behouden telefonische bereikbaarheid en fysieke balie.",
        meetingDate: "2026-01-20",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_loket_2",
        municipalityCode: "GM0173",
        title: "Motie fysiek loket en contant geld bij gemeentehuis behouden",
        summaryText: "Geen digitaliseringsdwang voor ouderen; fysiek loket blijft open naast digitaal loket.",
        meetingDate: "2026-02-05",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_loket_3",
        municipalityCode: "GM0098",
        title: "Behoud fysiek loket gemeentehuis en betalen met contant geld",
        summaryText: "Laagdrempelige toegankelijkheid zonder digitaliseringsdwang.",
        meetingDate: "2026-02-18",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_loket_4",
        municipalityCode: "GM0166",
        title: "Motie fysiek loket gemeentehuis en contant geld behouden",
        summaryText: "Toegankelijke dienstverlening aan de balie en telefonische bereikbaarheid.",
        meetingDate: "2026-03-02",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });

      // Cluster B (3 gemeenten): VETO — invoeren diftar per kilo -> MOET WORDEN UITGESLOTEN
      insertMotion(db, {
        id: "m_diftar_invoer_1",
        municipalityCode: "GM0118",
        title: "Motie invoeren diftar per kilo restafval",
        summaryText: "Verplichten en invoeren van diftar tariefsysteem per kilo restafval.",
        meetingDate: "2026-01-12",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_diftar_invoer_2",
        municipalityCode: "GM0164",
        title: "Motie invoeren diftar per kilo restafval",
        summaryText: "Invoering van diftar per kilo om restafval te meten.",
        meetingDate: "2026-01-19",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_diftar_invoer_3",
        municipalityCode: "GM0114",
        title: "Motie invoeren diftar per kilo voor restafval",
        summaryText: "Invoeren diftar per kilo tariefsysteem.",
        meetingDate: "2026-02-01",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });

      // Cluster C (3 gemeenten): Brug-thema Wonen — pre-mantelzorgwoningen & woningsplitsing -> AL INGEDIEND in Steenwijkerland
      insertMotion(db, {
        id: "m_mantel_1",
        municipalityCode: "GM0118",
        title: "Motie vergunningsvrij toestaan pre-mantelzorgwoningen en woningsplitsing",
        summaryText: "Ruimte voor pre-mantelzorgwoningen en erfdelen voor doorstroming senioren.",
        meetingDate: "2026-01-10",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_mantel_2",
        municipalityCode: "GM0173",
        title: "Motie pre-mantelzorgwoningen en woningsplitsing makkelijker toestaan",
        summaryText: "Stimuleren pre-mantelzorgwoningen, erfdelen en woningsplitsing.",
        meetingDate: "2026-01-24",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_mantel_3",
        municipalityCode: "GM0098",
        title: "Pre-mantelzorgwoningen en woningsplitsing versoepelen op het erf",
        summaryText: "Snellere toestemming voor pre-mantelzorgwoningen en doorstroming ouderen.",
        meetingDate: "2026-02-11",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });

      // Lokale Steenwijkerland-motie over exact dat onderwerp (voor Poort 5 dubbelcheck!)
      insertMotion(db, {
        id: "m_swl_mantel",
        municipalityCode: "GM1708",
        title: "Motie versoepelen pre-mantelzorgwoningen en woningsplitsing in Steenwijkerland",
        summaryText: "De raad van Steenwijkerland verzoekt ruimte te bieden voor pre-mantelzorgwoningen en erfdelen.",
        meetingDate: "2025-11-15",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });

      // Ruis-moties (verschillende losse onderwerpen) zodat inverted index aantoonbaar paren overslaat (geen O(N²))
      insertMotion(db, {
        id: "m_noise_1",
        municipalityCode: "GM0164",
        title: "Onderhoud zwembad dakconstructie sportcomplex",
        meetingDate: "2026-01-15",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });
      insertMotion(db, {
        id: "m_noise_2",
        municipalityCode: "GM0114",
        title: "Hondenlosloopgebied hekwerk parklaan herstellen",
        meetingDate: "2026-01-18",
        votesSummary: BROAD_VOTES_LEFT_RIGHT,
      });

      const result = await recomputeMotieRadarClusters({
        db,
        targetMunicipality: "Steenwijkerland",
        nowFn: () => fixedNow,
        otherPartiesManifestos: OTHER_PARTIES_MANIFESTOS,
        localWebsiteRefs: [],
      });

      // Worker Thread & Inverted Index verificatie
      expect(result.workerStats.executedInWorker).toBe(true);
      expect(result.workerStats.evaluatedPairs).toBeLessThan(result.workerStats.totalPossiblePairs);

      // Diftar invoeren moet zijn uitgesloten door Poort 4 veto
      expect(result.clustersExcludedByVeto).toBeGreaterThanOrEqual(1);
      expect(
        result.clusters.some((c) => c.canonicalTitle.toLowerCase().includes("diftar"))
      ).toBe(false);

      // Cluster A (fysiek loket) moet hoog scoren, 4 gemeenten, brug_thema, NIEUW in Steenwijkerland
      const loketCluster = result.clusters.find((c) =>
        c.canonicalTitle.toLowerCase().includes("loket")
      );
      expect(loketCluster).toBeDefined();
      expect(loketCluster!.municipalityCount).toBe(4);
      expect(loketCluster!.themeCategory).toBe("brug_thema");
      expect(loketCluster!.directionStatus).toBe("positief");
      expect(loketCluster!.steenwijkerlandStatus).toBe("nieuw");
      expect(loketCluster!.ruralRelevanceScore).toBeGreaterThan(8);
      expect(loketCluster!.decisionTrace.gate2.leftRightBridgeMotionCount).toBe(4);
      expect(loketCluster!.decisionTrace.scoreBreakdown.totalScore).toBe(loketCluster!.totalScore);

      // Cluster C (pre-mantelzorgwoningen) moet AL INGEDIEND zijn in Steenwijkerland + lokale fractie-overlap hebben
      const mantelCluster = result.clusters.find((c) =>
        c.canonicalTitle.toLowerCase().includes("mantelzorg")
      );
      expect(mantelCluster).toBeDefined();
      expect(mantelCluster!.municipalityCount).toBe(3);
      expect(mantelCluster!.steenwijkerlandStatus).toBe("al_ingediend");
      expect(mantelCluster!.steenwijkerlandMatches.length).toBeGreaterThanOrEqual(1);
      expect(mantelCluster!.steenwijkerlandMatches[0].id).toBe("m_swl_mantel");
      expect(mantelCluster!.localPartyOverlaps.length).toBeGreaterThan(0);

      // Query & detail endpoints tegen SQLite
      const onlyNew = queryRadarClusters({ steenwijkerlandStatus: "nieuw" }, { db, nowFn: () => fixedNow });
      expect(onlyNew.clusters.some((c) => c.id === loketCluster!.id)).toBe(true);
      expect(onlyNew.clusters.some((c) => c.id === mantelCluster!.id)).toBe(false);

      const detail = getRadarClusterDetail(loketCluster!.id, { db });
      expect(detail).not.toBeNull();
      expect(detail!.motions.length).toBe(4);
      expect(detail!.cluster.decisionTrace.gate3.municipalityCount).toBe(4);
    });

    it("matcht lokale partijen uit otherPartiesPrograms.ts op een woningbouw/mantelzorg-onderwerp", () => {
      const overlaps = matchLocalPartyOverlaps({
        title: "Starterswoningen, seniorenwoningen en mantelzorgwoningen voor eigen inwoners",
        combinedText:
          "Betaalbare woningbouw voor starters en ouderen, mantelzorgwoningen en erfdelen in kleine kernen.",
        manifestos: OTHER_PARTIES_MANIFESTOS,
      });
      expect(overlaps.length).toBeGreaterThan(0);
      expect(overlaps[0]).toHaveProperty("partyId");
      expect(overlaps[0]).toHaveProperty("partyName");
      expect(overlaps[0]).toHaveProperty("stance");
    });

    it("slaat hoogfrequente termen (>25% van corpus) over in de inverted index en vermijdt O(N²) vergelijkingen", async () => {
      const db = createIsolatedDb();
      const fixedNow = Date.parse("2026-04-01T12:00:00Z");
      insertMunicipality(db, { code: "GM1708", name: "Steenwijkerland", slug: "steenwijkerland", province: "Overijssel", population: 45500 });

      for (let i = 1; i <= 45; i++) {
        const code = `GM${String(2000 + i)}`;
        insertMunicipality(db, {
          code,
          name: `Testgemeente ${i}`,
          slug: `testgemeente-${i}`,
          province: "Overijssel",
          population: 35000,
        });

        // Boilerplate term 'beleidsplan' appears in ALL 45 motions (>25%), while only 3 share 'pinautomaat geldautomaat dorpskern'
        const uniqueTopic =
          i <= 3
            ? "behoud pinautomaat en geldautomaat in dorpskern beleidsplan"
            : `uniek onderwerp nummer${i} lokaal beleidsplan actiepunt${i}`;
        insertMotion(db, {
          id: `m_scale_${i}`,
          municipalityCode: code,
          title: `Motie ${uniqueTopic}`,
          meetingDate: "2026-02-15",
          votesSummary: BROAD_VOTES_LEFT_RIGHT,
        });
      }

      const res = await recomputeMotieRadarClusters({
        db,
        targetMunicipality: "Steenwijkerland",
        nowFn: () => fixedNow,
        otherPartiesManifestos: OTHER_PARTIES_MANIFESTOS,
        localWebsiteRefs: [],
      });

      expect(res.workerStats.executedInWorker).toBe(true);
      expect(res.workerStats.skippedHighFreqTermsCount).toBeGreaterThanOrEqual(1);
      expect(res.workerStats.skippedHighFreqTermsSample).toContain("beleidsplan");
      // 45*44/2 = 990 possible pairs; inverted index should evaluate only a tiny fraction (< 20)
      expect(res.workerStats.totalPossiblePairs).toBe(990);
      expect(res.workerStats.evaluatedPairs).toBeLessThan(20);
      expect(res.clusters.length).toBe(1);
      expect(res.clusters[0].canonicalTitle.toLowerCase()).toContain("pinautomaat");
      expect(res.clusters[0].municipalityCount).toBe(3);
    });
  });

  // --------------------------------------------------------------------------
  // 4. CONFIGURATIE & OPTIONELE GRATIS LLM-ADAPTER
  // --------------------------------------------------------------------------
  describe("Configuratie-opslag & optionele gratis LLM-adapter (standaard uit)", () => {
    it("slaat aangepaste drempels, customKeywords en customVetoTerms op in rk_radar_config", () => {
      const db = createIsolatedDb();
      const initial = getMotieRadarConfig({ db });
      expect(initial.config.minMunicipalities).toBe(3);

      const saved = saveMotieRadarConfig(
        {
          minMunicipalities: 2,
          minSupportPct: 82,
          customKeywords: ["buurtbus", "dorpshuis"],
          customVetoTerms: ["parkeerschijfzone"],
        },
        { db }
      );
      expect(saved.config.minMunicipalities).toBe(2);
      expect(saved.config.minSupportPct).toBe(82);
      expect(saved.config.customKeywords).toEqual(["buurtbus", "dorpshuis"]);
      expect(saved.config.customVetoTerms).toEqual(["parkeerschijfzone"]);

      const reloaded = getMotieRadarConfig({ db });
      expect(reloaded.config.minMunicipalities).toBe(2);
      expect(reloaded.config.customVetoTerms).toEqual(["parkeerschijfzone"]);
    });

    it("houdt optionele gratis LLM-adapter standaard uitgeschakeld als FREE_LLM_BASE_URL leeg is", async () => {
      expect(isFreeLlmConfigured("")).toBe(false);

      const dummyCluster = {
        id: "rkc_test",
        canonicalTitle: "Behoud fysiek loket",
        themeCategory: "brug_thema" as const,
        directionStatus: "positief" as const,
        matchedStandpunten: [],
        localPartyOverlaps: [],
        municipalityCount: 4,
        avgSupportPct: 92,
        crossPartyBreadthScore: 22,
        ruralRelevanceScore: 12,
        programMatchScore: 35,
        totalScore: 88,
        steenwijkerlandStatus: "nieuw" as const,
        steenwijkerlandMatches: [],
        decisionTrace: {} as any,
        representativeMotionId: "m1",
        motionIds: ["m1"],
        computedAt: new Date().toISOString(),
      };

      await expect(
        draftSteenwijkerlandMotion(dummyCluster, null, { baseUrl: "" })
      ).rejects.toThrow(FreeLlmNotConfiguredError);
    });
  });
});
