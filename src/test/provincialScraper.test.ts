import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import {
  buildProvincialFilterProfile,
  parseDrentheArchiveMeetings,
  parseDrentheMeetingDocuments,
  preFilterProvincialDocumentTitle,
  classifyProvincialDocumentGeneric,
} from "../server/provincialScraperService";
import {
  buildHoogeveenWijkenRecords,
  distributeProvincialDocumentsToWijken,
} from "../server/wijkDistributionService";
import { isAllowedOfficialUrl } from "../server/safeOutboundFetch";
import { isDrentheMunicipalityName } from "../server/partySettingsService";

const ARCHIVE_HTML_PATH = path.resolve(
  process.cwd(),
  "public/assets/aistudio/Archief_Provinciale_Staten__PS__in_2026___Drents_parlement_79a1c5e6.html"
);

const MEETING_HTML_PATH = path.resolve(
  process.cwd(),
  "public/assets/aistudio/Provinciale_Staten__PS__16_december_2026_11_00_00__Drents_parlement_d8bb036f.html"
);

const HOOGEVEEN_WIJKEN = buildHoogeveenWijkenRecords();

function findDocByPattern(
  docs: ReturnType<typeof parseDrentheMeetingDocuments>,
  pattern: RegExp
) {
  return docs.find(
    (d) => pattern.test(d.title) || pattern.test(d.agendaTitle || "")
  );
}

describe("Drents Parlement (GO. vergaderen 9.0) & Generieke Provincie-scraper", () => {
  it("parses all 2026 Provinciale Staten meetings from the real Drents Parlement archive HTML", () => {
    const html = fs.readFileSync(ARCHIVE_HTML_PATH, "utf-8");
    const meetings = parseDrentheArchiveMeetings(
      html,
      "https://www.drentsparlement.nl",
      "Provinciale Staten (PS)"
    );

    expect(meetings.length).toBeGreaterThanOrEqual(10);
    expect(meetings.every((m) => m.url.startsWith("https://www.drentsparlement.nl/"))).toBe(true);
    expect(meetings.some((m) => m.dateIso === "2026-11-11")).toBe(true);
    expect(meetings.some((m) => m.dateIso === "2026-01-06")).toBe(true);
    expect(meetings.every((m) => /^\d{4}-\d{2}-\d{2}$/.test(m.dateIso))).toBe(true);
  });

  it("parses agenda items, PDF links and metadata from the real 16 december 2026 PS meeting HTML", () => {
    const html = fs.readFileSync(MEETING_HTML_PATH, "utf-8");
    const docs = parseDrentheMeetingDocuments(
      html,
      "https://www.drentsparlement.nl/Vergaderingen/Provinciale-Staten-PS/2026/16-december/11:00",
      {
        meetingTitle: "Provinciale Staten (PS) 16 december 2026",
        dateIso: "2026-12-16",
        organ: "Provinciale Staten (PS)",
      }
    );

    expect(docs.length).toBeGreaterThan(25);
    expect(docs.every((d) => d.downloadUrl.startsWith("https://www.drentsparlement.nl/"))).toBe(true);
    expect(docs.every((d) => d.title.trim().length > 0)).toBe(true);

    // Check key real pieces from the 16 december 2026 meeting are parsed cleanly
    expect(findDocByPattern(docs, /Norgerbrug|Norgervaart/i)).toBeDefined();
    expect(findDocByPattern(docs, /Drents Museum/i)).toBeDefined();
    expect(findDocByPattern(docs, /Belastingverordening provincie Drenthe/i)).toBeDefined();
    expect(findDocByPattern(docs, /Participatieverordening/i)).toBeDefined();
    expect(findDocByPattern(docs, /Meedoenpas/i)).toBeDefined();
  });

  it("rejects external-municipality and procedural Drenthe documents for Hoogeveen BEFORE PDF download", () => {
    const html = fs.readFileSync(MEETING_HTML_PATH, "utf-8");
    const docs = parseDrentheMeetingDocuments(
      html,
      "https://www.drentsparlement.nl/Vergaderingen/Provinciale-Staten-PS/2026/16-december/11:00",
      {
        meetingTitle: "Provinciale Staten (PS) 16 december 2026",
        dateIso: "2026-12-16",
        organ: "Provinciale Staten (PS)",
      }
    );

    const profile = buildProvincialFilterProfile(
      {
        municipalityName: "Hoogeveen",
        provinceProvider: "drenthe_go",
        provinceName: "Drenthe",
        provinceIncludeGeneric: true,
      },
      HOOGEVEEN_WIJKEN
    );

    const externalPatterns = [
      /Norgerbrug|Norgervaart/i,
      /Drents Museum/i,
      /Veenhuizen/i,
      /Fochtelo[oö]erveen/i,
      /Beilen/i,
      /Havelte/i,
      /Dwingelderveld/i,
      /Ter Apel|Emmen/i,
    ];

    for (const rx of externalPatterns) {
      const doc = findDocByPattern(docs, rx);
      expect(doc, `Expected fixture doc matching ${rx}`).toBeDefined();
      const stage1 = preFilterProvincialDocumentTitle(
        { title: doc!.title, agendaTitle: doc!.agendaTitle, meetingTitle: doc!.meetingTitle },
        profile
      );
      expect(stage1.decided, `Expected fast pre-filter rejection for "${doc!.title}"`).toBe(true);
      expect(stage1.result?.opslaan, `Expected opslaan=false for "${doc!.title}"`).toBe(false);
    }

    // Procedural housekeeping docs must also be skipped before download
    const proceduralSamples = [
      { title: "Ontslagbrief Statenlid X", agendaTitle: "B8 - Ontslagbrief Statenlid" },
      { title: "Ontheffing vereiste van ingezetenschap gedeputeerde", agendaTitle: "G-5 Ontheffing ingezetenschap" },
      { title: "Lekken uit de ambtelijke organisatie", agendaTitle: "A5 - Lekken vanuit de ambtelijke organisatie" },
    ];
    for (const sample of proceduralSamples) {
      const stage1 = preFilterProvincialDocumentTitle(sample, profile);
      expect(stage1.decided).toBe(true);
      expect(stage1.result?.opslaan).toBe(false);
    }
  });

  it("keeps generic Drenthe policy documents as Provinciebreed for Hoogeveen and honors provinceIncludeGeneric=false", async () => {
    const html = fs.readFileSync(MEETING_HTML_PATH, "utf-8");
    const docs = parseDrentheMeetingDocuments(
      html,
      "https://www.drentsparlement.nl/Vergaderingen/Provinciale-Staten-PS/2026/16-december/11:00",
      {
        meetingTitle: "Provinciale Staten (PS) 16 december 2026",
        dateIso: "2026-12-16",
        organ: "Provinciale Staten (PS)",
      }
    );

    const profileWithGeneric = buildProvincialFilterProfile(
      {
        municipalityName: "Hoogeveen",
        provinceProvider: "drenthe_go",
        provinceName: "Drenthe",
        provinceIncludeGeneric: true,
      },
      HOOGEVEEN_WIJKEN
    );

    const profileLocalOnly = buildProvincialFilterProfile(
      {
        municipalityName: "Hoogeveen",
        provinceProvider: "drenthe_go",
        provinceName: "Drenthe",
        provinceIncludeGeneric: false,
      },
      HOOGEVEEN_WIJKEN
    );

    const genericPatterns = [
      /Belastingverordening provincie Drenthe/i,
      /Participatieverordening/i,
      /Meedoenpas/i,
      /Geluidproductieplafonds/i,
      /Luchtvaart/i,
    ];

    for (const rx of genericPatterns) {
      const doc = findDocByPattern(docs, rx);
      expect(doc, `Expected fixture doc matching ${rx}`).toBeDefined();

      const kept = await classifyProvincialDocumentGeneric(
        { title: doc!.title, agendaTitle: doc!.agendaTitle, meetingTitle: doc!.meetingTitle },
        profileWithGeneric,
        { skipAi: true }
      );
      expect(kept.opslaan, `Expected generic doc "${doc!.title}" to be kept`).toBe(true);
      expect(kept.scope).toBe("Provinciebreed");

      const skipped = await classifyProvincialDocumentGeneric(
        { title: doc!.title, agendaTitle: doc!.agendaTitle, meetingTitle: doc!.meetingTitle },
        profileLocalOnly,
        { skipAi: true }
      );
      expect(skipped.opslaan, `Expected generic doc "${doc!.title}" to be skipped when includeGeneric=false`).toBe(false);
    }
  });

  it("keeps Hoogeveen & wijk/kern documents (including shared border names Alteveer & Kerkenveld) and populates matchedWijkSlugs", async () => {
    const profile = buildProvincialFilterProfile(
      {
        municipalityName: "Hoogeveen",
        provinceProvider: "drenthe_go",
        provinceName: "Drenthe",
        provinceIncludeGeneric: false,
      },
      HOOGEVEEN_WIJKEN
    );

    const localSamples = [
      { title: "Provinciale subsidie dorpshuis Hollandscheveld", expectedSlug: "hollandscheveld" },
      { title: "Verkeersveiligheid N375 bij Pesse en aansluiting A28", expectedSlug: "pesse" },
      { title: "Herinrichting gebiedsontwikkeling Elim", expectedSlug: "elim" },
      { title: "Buitengebied en fietspad Alteveer en Kerkenveld", expectedSlug: "alteveer" },
      { title: "Bereikbaarheid station Hoogeveen en Spoorzone", expectedSlug: null },
    ];

    for (const sample of localSamples) {
      const res = await classifyProvincialDocumentGeneric(
        { title: sample.title },
        profile,
        { skipAi: true }
      );
      expect(res.opslaan, `Expected "${sample.title}" to be kept for Hoogeveen`).toBe(true);
      expect(res.scope).toBe("Lokaal - Hoogeveen");
      if (sample.expectedSlug) {
        expect(res.matchedWijkSlugs).toContain(sample.expectedSlug);
      }
    }
  });

  it("works generically for any other Drenthe municipality (Emmen, Assen) and preserves Overijssel/Steenwijkerland", async () => {
    // Emmen profile
    const emmenProfile = buildProvincialFilterProfile(
      {
        municipalityName: "Emmen",
        provinceProvider: "drenthe_go",
        provinceName: "Drenthe",
        provinceIncludeGeneric: true,
      },
      []
    );
    const emmenBus = await classifyProvincialDocumentGeneric(
      { title: "Pendelbus Ter Apel - Emmen voortzetting proef" },
      emmenProfile,
      { skipAi: true }
    );
    expect(emmenBus.opslaan).toBe(true);
    expect(emmenBus.scope).toBe("Lokaal - Emmen");

    const emmenRejectsAssen = preFilterProvincialDocumentTitle(
      { title: "Statenbrief financiering verbouwing Drents Museum in Assen" },
      emmenProfile
    );
    expect(emmenRejectsAssen.decided).toBe(true);
    expect(emmenRejectsAssen.result?.opslaan).toBe(false);

    // Assen profile
    const assenProfile = buildProvincialFilterProfile(
      {
        municipalityName: "Assen",
        provinceProvider: "drenthe_go",
        provinceName: "Drenthe",
        provinceIncludeGeneric: true,
      },
      []
    );
    const assenMuseum = await classifyProvincialDocumentGeneric(
      { title: "Statenbrief financiering verbouwing Drents Museum" },
      assenProfile,
      { skipAi: true }
    );
    expect(assenMuseum.opslaan).toBe(true);
    expect(assenMuseum.scope).toBe("Lokaal - Assen");

    const assenRejectsHoogeveen = preFilterProvincialDocumentTitle(
      { title: "Verkeersstudie rondweg Hoogeveen en Hollandscheveld" },
      assenProfile
    );
    expect(assenRejectsHoogeveen.decided).toBe(true);
    expect(assenRejectsHoogeveen.result?.opslaan).toBe(false);

    // Overijssel / Steenwijkerland backward compatibility
    const oslProfile = buildProvincialFilterProfile(
      {
        municipalityName: "Steenwijkerland",
        provinceProvider: "overijssel_notubiz",
        provinceName: "Overijssel",
        provinceIncludeGeneric: true,
      },
      []
    );
    const oslGiethoorn = await classifyProvincialDocumentGeneric(
      { title: "Provinciale bijdrage waterkwaliteit Giethoorn en Weerribben" },
      oslProfile,
      { skipAi: true }
    );
    expect(oslGiethoorn.opslaan).toBe(true);
    expect(oslGiethoorn.scope).toBe("Lokaal - Steenwijkerland");

    const oslRejectsEnschede = preFilterProvincialDocumentTitle(
      { title: "Provinciale subsidie binnenstad Enschede" },
      oslProfile
    );
    expect(oslRejectsEnschede.decided).toBe(true);
    expect(oslRejectsEnschede.result?.opslaan).toBe(false);

    // Municipality helper check
    expect(isDrentheMunicipalityName("Hoogeveen")).toBe(true);
    expect(isDrentheMunicipalityName("Emmen")).toBe(true);
    expect(isDrentheMunicipalityName("De Wolden")).toBe(true);
    expect(isDrentheMunicipalityName("Steenwijkerland")).toBe(false);
  });

  it("distributes matching Drenthe provincial documents to Hoogeveen wijken & kernen records", () => {
    const mockDb = {
      wijken: buildHoogeveenWijkenRecords(),
    };

    const sampleDocs = [
      {
        id: "drenthe-1",
        titel: "Provinciale investering N375 bij Pesse",
        datum: "2026-12-16",
        gremium: "Provinciale Staten (PS)",
        scope: "Lokaal - Hoogeveen",
        opslaan: true,
        local_url: "/uploads/documents/drenthe/pesse-n375.pdf",
        bron_url: "https://www.drentsparlement.nl/document/1",
        matchedWijkSlugs: ["pesse"],
        reden: "Lokaal relevant voor Hoogeveen (Pesse)",
      },
      {
        id: "drenthe-2",
        titel: "Leefbaarheid dorpskernen Hollandscheveld en Elim",
        datum: "2026-12-16",
        gremium: "Statencommissie",
        scope: "Lokaal - Hoogeveen",
        opslaan: true,
        local_url: "/uploads/documents/drenthe/hollandscheveld-elim.pdf",
        bron_url: "https://www.drentsparlement.nl/document/2",
        reden: "Lokaal relevant voor Hoogeveen",
      },
      {
        id: "drenthe-3",
        titel: "Externe kwestie zonder relevantie",
        datum: "2026-12-16",
        gremium: "Provinciale Staten (PS)",
        scope: "Lokaal - Externe Gemeente",
        opslaan: false,
      },
    ];

    const result = distributeProvincialDocumentsToWijken(mockDb, sampleDocs, {
      provinceName: "Drenthe",
      provinceProvider: "drenthe_go",
    });

    expect(result.documentsProcessed).toBe(2);
    expect(result.documentsMatched).toBe(2);
    expect(result.totalLinksCreated).toBeGreaterThanOrEqual(3);

    const pesse = mockDb.wijken.find((w) => w.slug === "pesse");
    const hollandscheveld = mockDb.wijken.find((w) => w.slug === "hollandscheveld");
    const elim = mockDb.wijken.find((w) => w.slug === "elim");
    const krakeel = mockDb.wijken.find((w) => w.slug === "krakeel");

    expect(pesse?.linkedProvincialDocuments?.map((d: any) => d.id)).toContain("drenthe-1");
    expect(hollandscheveld?.linkedProvincialDocuments?.map((d: any) => d.id)).toContain("drenthe-2");
    expect(elim?.linkedProvincialDocuments?.map((d: any) => d.id)).toContain("drenthe-2");
    expect(krakeel?.linkedProvincialDocuments?.length ?? 0).toBe(0);
  });

  it("enforces strict SSRF/domain allowlist for Drents Parlement and rejects unsafe URLs", () => {
    expect(isAllowedOfficialUrl("https://www.drentsparlement.nl/Vergaderingen/Provinciale-Staten-PS/2026")).toBe(true);
    expect(isAllowedOfficialUrl("https://stateninformatie.drentsparlement.nl/document.pdf")).toBe(true);
    expect(isAllowedOfficialUrl("https://www.drenthe.nl/actueel")).toBe(true);
    expect(isAllowedOfficialUrl("http://127.0.0.1:3000/admin")).toBe(false);
    expect(isAllowedOfficialUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedOfficialUrl("https://evil.example/drentsparlement.nl")).toBe(false);
    expect(isAllowedOfficialUrl("file:///etc/passwd")).toBe(false);
  });
});
