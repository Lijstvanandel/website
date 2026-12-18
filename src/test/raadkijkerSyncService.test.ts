import { describe, it, expect, beforeEach } from "vitest";
import initSqlJs from "sql.js";
import zlib from "node:zlib";
import { Readable } from "node:stream";
import {
  ensureRaadkijkerSchema,
  recoverStaleRaadkijkerSyncRuns,
} from "../server/sqliteDatabase.js";
import { isAllowedOfficialUrl } from "../server/safeOutboundFetch.js";
import {
  RAADKIJKER_DUMP_URLS,
  RaadkijkerRateLimiter,
  RaadkijkerRateLimitError,
  buildRaadkijkerMotionUrl,
  fetchMotionFullDetails,
  getRaadkijkerStatus,
  normalizeRaadkijkerApiKey,
  normalizeRaadkijkerSourceUrl,
  parseCsvStream,
  runBulkSync,
  runIncrementalSync,
  type FetchJsonResult,
} from "../server/raadkijkerSyncService.js";

function gzippedStreamFromCsv(csvText: string, chunkSize = 64): Readable {
  const gz = zlib.gzipSync(Buffer.from(csvText, "utf-8"));
  const chunks: Buffer[] = [];
  for (let i = 0; i < gz.length; i += chunkSize) {
    chunks.push(gz.subarray(i, i + chunkSize));
  }
  return Readable.from(chunks);
}

function queryAll(db: any, sql: string, params: any[] = []): Record<string, any>[] {
  const res = db.exec(sql, params);
  if (!res || res.length === 0) return [];
  const { columns, values } = res[0];
  return values.map((vals: any[]) => {
    const row: Record<string, any> = {};
    columns.forEach((c: string, i: number) => {
      row[c] = vals[i];
    });
    return row;
  });
}

describe("RaadKijker Data-pipeline, Streaming Sync & API v2 (Fase 1)", () => {
  let db: any;
  const fixedNowMs = Date.parse("2026-06-15T12:00:00.000Z");

  beforeEach(async () => {
    const SQL = await initSqlJs();
    db = new SQL.Database();
    ensureRaadkijkerSchema(db);
  });

  it("allows https://raadkijker.nl on the official outbound allowlist and rejects unsafe URLs", () => {
    expect(isAllowedOfficialUrl("https://raadkijker.nl/api/dumps/moties.csv.gz")).toBe(true);
    expect(isAllowedOfficialUrl("https://api.raadkijker.nl/v2/motions")).toBe(true);
    expect(isAllowedOfficialUrl("http://raadkijker.nl/api/dumps/moties.csv.gz")).toBe(false);
    expect(isAllowedOfficialUrl("https://evil-raadkijker.nl/api/dumps/moties.csv.gz")).toBe(false);
    expect(isAllowedOfficialUrl("https://127.0.0.1/api/dumps/moties.csv.gz")).toBe(false);
  });

  it("parses RFC-4180 CSV streams across arbitrary chunk boundaries (BOM, quotes, doubled quotes, embedded newlines)", async () => {
    const csv =
      '\uFEFFid,titel,samenvatting\r\n' +
      'm-1,"Motie ""Contant Geld"", altijd welkom","Regel 1\nRegel 2 met, komma"\r\n' +
      'm-2,Eenvoudige titel,"Nog een ""citaat"""\n';

    const buf = Buffer.from(csv, "utf-8");
    const tinyChunks: Buffer[] = [];
    for (let i = 0; i < buf.length; i += 7) {
      tinyChunks.push(buf.subarray(i, i + 7));
    }

    let parsedHeaders: string[] = [];
    const rows: string[][] = [];

    const result = await parseCsvStream(Readable.from(tinyChunks), {
      onHeaders: (h) => {
        parsedHeaders = h;
      },
      onRow: (r) => {
        rows.push(r);
      },
    });

    expect(parsedHeaders).toEqual(["id", "titel", "samenvatting"]);
    expect(result.rowCount).toBe(2);
    expect(rows[0]).toEqual([
      "m-1",
      'Motie "Contant Geld", altijd welkom',
      "Regel 1\nRegel 2 met, komma",
    ]);
    expect(rows[1]).toEqual(["m-2", "Eenvoudige titel", 'Nog een "citaat"']);
  });

  it("streams gzipped Dutch v1 CSV dumps with in-flight filtering, vote aggregation, and local doc scoping", async () => {
    const gemeentenCsv = [
      "cbs_code,gemeente_naam,slug,provincie,inwonertal",
      "GM1708,Steenwijkerland,steenwijkerland,Overijssel,45200",
      "GM0118,Hoogeveen,hoogeveen,Drenthe,56400",
      "GM0193,Zwolle,zwolle,Overijssel,132000",
    ].join("\n");

    const raadsledenCsv = [
      "raadslid_id,fractie,gemeente_code",
      "r-1,OSL,GM1708",
      "r-2,VVD,GM1708",
      "r-3,CDA,GM0118",
      "r-4,PvdA,GM0118",
      "r-5,ChristenUnie,GM0118",
      "r-6,D66,GM0193",
    ].join("\n");

    const motiesCsv = [
      "motie_id,gemeente_code,onderwerp,samenvatting,soort,uitslag,vergaderdatum,indiener,bron_url",
      // 1. Target municipality (Steenwijkerland) within 24m, even though rejected -> MUST KEEP
      'm-sw-recent,GM1708,"Motie behoud dorpshuis, inclusief ""kantine""","Korte\ntoelichting",motie,verworpen,2025-11-10,OSL,https://raadkijker.nl/moties/m-sw-recent',
      // 2. Target municipality older than 24m -> MUST DROP
      "m-sw-old,GM1708,Oude lokale motie,Oud,motie,aangenomen,2023-01-15,OSL,https://raadkijker.nl/moties/m-sw-old",
      // 3. National adopted motion within 18m -> MUST KEEP
      "m-hgv-adopted,GM0118,Motie contant geld bij gemeenteloket,Toegankelijk betalen,motie,aangenomen,2026-02-20,CDA,https://raadkijker.nl/moties/m-hgv-adopted",
      // 4. National rejected motion within 18m -> MUST DROP
      "m-hgv-rejected,GM0118,Motie parkeertarief verhogen,Duurder,motie,verworpen,2026-03-01,PvdA,https://raadkijker.nl/moties/m-hgv-rejected",
      // 5. National adopted motion older than 18m -> MUST DROP
      "m-zw-old,GM0193,Motie oude subsidie,Oud,motie,aangenomen,2024-06-01,D66,https://raadkijker.nl/moties/m-zw-old",
      // 6. National amendment within 48m (even if rejected) -> MUST KEEP for Amendementen-Scanner
      "a-zw-amend,GM0193,Amendement begroting,Amendement,amendement,verworpen,2026-04-01,D66,https://raadkijker.nl/moties/a-zw-amend",
      // 7. National amendment older than 48m -> MUST DROP
      "a-zw-old,GM0193,Oud amendement 2020,Oud,amendement,aangenomen,2020-04-01,D66,https://raadkijker.nl/moties/a-zw-old",
      // 8. Non-motion / non-amendment document type -> MUST DROP
      "o-zw-other,GM0193,Initiatiefvoorstel overig,Overig,initiatiefvoorstel,aangenomen,2026-04-01,D66,https://raadkijker.nl/moties/o-zw-other",
    ].join("\n");

    const stemmenCsv = [
      "motie_id,raadslid_id,stem",
      "m-hgv-adopted,r-3,voor",
      "m-hgv-adopted,r-4,voor",
      "m-hgv-adopted,r-5,tegen",
      "m-hgv-adopted,r-6,onthouden",
      // Votes for dropped motion -> MUST BE IGNORED
      "m-hgv-rejected,r-3,tegen",
      "m-hgv-rejected,r-4,voor",
      // Local motion votes -> MUST BE AGGREGATED
      "m-sw-recent,r-1,voor",
      "m-sw-recent,r-2,tegen",
    ].join("\n");

    const documentenCsv = [
      "stuk_id,gemeente_code,titel,soort,vergaderdatum,url",
      "doc-sw-1,GM1708,Raadsvoorstel Dorpshuizen 2026,raadsvoorstel,2026-01-20,https://raadkijker.nl/doc/doc-sw-1",
      "doc-sw-old,GM1708,Oud archiefstuk 2022,raadsvoorstel,2022-05-10,https://raadkijker.nl/doc/doc-sw-old",
      "doc-hgv-1,GM0118,Raadsvoorstel Hoogeveen,raadsvoorstel,2026-02-01,https://raadkijker.nl/doc/doc-hgv-1",
    ].join("\n");

    const dumpMap: Record<string, string> = {
      [RAADKIJKER_DUMP_URLS.gemeenten]: gemeentenCsv,
      [RAADKIJKER_DUMP_URLS.raadsleden]: raadsledenCsv,
      [RAADKIJKER_DUMP_URLS.moties]: motiesCsv,
      [RAADKIJKER_DUMP_URLS.stemmen]: stemmenCsv,
      [RAADKIJKER_DUMP_URLS.documenten]: documentenCsv,
    };

    const { stats, lastModifiedSince } = await runBulkSync({
      db,
      targetMunicipality: "Steenwijkerland",
      syncMonths: 18,
      nowFn: () => fixedNowMs,
      fetchStream: async (url) => {
        const csv = dumpMap[url];
        if (!csv) throw new Error(`Unexpected dump URL: ${url}`);
        return gzippedStreamFromCsv(csv, 32);
      },
    });

    expect(stats.targetMunicipalityCode).toBe("GM1708");
    expect(stats.municipalitiesLoaded).toBe(3);
    expect(stats.councillorsIndexed).toBe(6);
    expect(stats.motionsScanned).toBe(8);
    expect(stats.motionsKept).toBe(3);
    expect(stats.motionsLocalKept).toBe(1);
    expect(stats.motionsNationalKept).toBe(1);
    expect(stats.amendmentsKept).toBe(1);
    expect(stats.votesScanned).toBe(8);
    expect(stats.votesMatched).toBe(6);
    expect(stats.localDocsScanned).toBe(3);
    expect(stats.localDocsKept).toBe(1);
    expect(lastModifiedSince).toBe("2026-06-15T12:00:00.000Z");

    // Verify kept motions + recent amendment and aggregated votes_summary_json
    const motions = queryAll(db, "SELECT * FROM rk_motions ORDER BY id ASC");
    expect(motions.map((m) => m.id)).toEqual(["a-zw-amend", "m-hgv-adopted", "m-sw-recent"]);
    expect(motions[0].type).toBe("amendement");
    expect(motions[0].result).toBe("verworpen");

    const adoptedVotes = JSON.parse(motions[1].votes_summary_json);
    expect(adoptedVotes).toEqual({
      votes_for: 2,
      votes_against: 1,
      votes_abstain: 1,
      parties_for: { CDA: 1, PvdA: 1 },
      parties_against: { ChristenUnie: 1 },
    });

    expect(motions[2].title).toBe('Motie behoud dorpshuis, inclusief "kantine"');
    expect(motions[2].summary_text).toBe("Korte\ntoelichting");

    // Verify local docs strictly limited to Steenwijkerland within 24m
    const docs = queryAll(db, "SELECT * FROM rk_local_docs");
    expect(docs).toHaveLength(1);
    expect(docs[0].id).toBe("doc-sw-1");
    expect(docs[0].municipality_code).toBe("GM1708");

    // Verify sync run cursor recorded
    const runs = queryAll(db, "SELECT * FROM rk_sync_runs");
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("completed");
    expect(runs[0].last_modified_since).toBe("2026-06-15T12:00:00.000Z");
  });

  it("preserves cached full_text, proposers_json, and fetched_full_at across subsequent bulk re-syncs", async () => {
    const baseDumps: Record<string, string> = {
      [RAADKIJKER_DUMP_URLS.gemeenten]: "code,naam,slug,provincie,inwoners\nGM1708,Steenwijkerland,steenwijkerland,Overijssel,45200",
      [RAADKIJKER_DUMP_URLS.raadsleden]: "id,partij,gemeente_code\nr-1,OSL,GM1708",
      [RAADKIJKER_DUMP_URLS.moties]:
        "id,gemeente_code,titel,samenvatting,type,uitslag,datum,partij\nm-cache-1,GM1708,Motie contant geld,Kort,motie,aangenomen,2026-05-01,OSL",
      [RAADKIJKER_DUMP_URLS.stemmen]: "motie_id,raadslid_id,stem\nm-cache-1,r-1,voor",
      [RAADKIJKER_DUMP_URLS.documenten]: "id,gemeente_code,titel,type,datum\n",
    };

    // 1. Initial bulk sync
    await runBulkSync({
      db,
      targetMunicipality: "Steenwijkerland",
      nowFn: () => fixedNowMs,
      fetchStream: async (url) => gzippedStreamFromCsv(baseDumps[url]),
    });

    // 2. Graceful fallback when RAADKIJKER_API_KEY is missing
    const noKeyRes = await fetchMotionFullDetails("m-cache-1", {
      db,
      apiKey: "",
    });
    expect(noKeyRes.motion?.id).toBe("m-cache-1");
    expect(noKeyRes.fullTextAvailable).toBe(false);
    expect(noKeyRes.missingApiKey).toBe(true);
    expect(noKeyRes.fromCache).toBe(true);

    // 3. On-demand API v2 fetch populates full_text, proposers_json, fetched_full_at
    let apiCalls = 0;
    const fetched = await fetchMotionFullDetails("m-cache-1", {
      db,
      apiKey: "test-free-key",
      nowFn: () => fixedNowMs + 60_000,
      rateLimiter: new RaadkijkerRateLimiter({ nowFn: () => fixedNowMs }),
      fetchJson: async (): Promise<FetchJsonResult> => {
        apiCalls += 1;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            id: "m-cache-1",
            full_text: "Constaterende dat inwoners contant moeten kunnen betalen...",
            proposers: ["OSL", "CDA"],
          }),
          text: async () => "",
        };
      },
    });
    expect(apiCalls).toBe(1);
    expect(fetched.fullTextAvailable).toBe(true);
    expect(fetched.fromCache).toBe(false);

    // Second detail call must hit cache without making an API request
    const cachedAgain = await fetchMotionFullDetails("m-cache-1", {
      db,
      apiKey: "test-free-key",
      fetchJson: async () => {
        apiCalls += 1;
        throw new Error("Should not call API when fetched_full_at is set");
      },
    });
    expect(apiCalls).toBe(1);
    expect(cachedAgain.fromCache).toBe(true);
    expect(cachedAgain.motion?.full_text).toContain("contant moeten kunnen betalen");

    // 4. Subsequent bulk re-sync updates title but MUST preserve full_text, proposers_json, fetched_full_at
    const updatedDumps = {
      ...baseDumps,
      [RAADKIJKER_DUMP_URLS.moties]:
        "id,gemeente_code,titel,samenvatting,type,uitslag,datum,partij\nm-cache-1,GM1708,Motie contant geld (bijgewerkt),Kort nieuw,motie,aangenomen,2026-05-01,OSL",
    };

    await runBulkSync({
      db,
      targetMunicipality: "Steenwijkerland",
      nowFn: () => fixedNowMs + 120_000,
      fetchStream: async (url) => gzippedStreamFromCsv(updatedDumps[url]),
    });

    const row = queryAll(db, "SELECT * FROM rk_motions WHERE id = 'm-cache-1'")[0];
    expect(row.title).toBe("Motie contant geld (bijgewerkt)");
    expect(row.full_text).toBe("Constaterende dat inwoners contant moeten kunnen betalen...");
    expect(JSON.parse(row.proposers_json)).toEqual(["OSL", "CDA"]);
    expect(row.fetched_full_at).toBe("2026-06-15T12:01:00.000Z");
  });

  it("enforces rate limits (40/min & 4,000/day), handles HTTP 429 Retry-After, and guards incremental pagination", async () => {
    let clock = fixedNowMs;
    const sleeps: number[] = [];
    const limiter = new RaadkijkerRateLimiter({
      maxPerMinute: 3,
      maxPerDay: 5,
      nowFn: () => clock,
      sleepFn: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    // Acquire 3 immediately, 4th waits for minute window
    await limiter.acquire();
    await limiter.acquire();
    await limiter.acquire();
    expect(sleeps).toHaveLength(0);

    await limiter.acquire();
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(60_000);

    // 5th succeeds, 6th hits hard daily limit
    await limiter.acquire();
    await expect(limiter.acquire()).rejects.toThrow(RaadkijkerRateLimitError);

    // Test incremental sync with HTTP 429 retry + duplicate-page infinite-loop guard
    const incSleeps: number[] = [];
    const requestedUrls: string[] = [];
    let callIdx = 0;

    const incLimiter = new RaadkijkerRateLimiter({
      maxPerMinute: 40,
      maxPerDay: 4000,
      nowFn: () => fixedNowMs,
      sleepFn: async () => {},
    });

    // Seed a completed bulk run cursor
    db.run(
      `INSERT INTO rk_sync_runs (id, type, status, started_at, finished_at, last_modified_since)
       VALUES ('seed-bulk', 'bulk', 'completed', '2026-06-10T00:00:00.000Z', '2026-06-10T00:05:00.000Z', '2026-06-10T00:00:00.000Z')`
    );

    const incRes = await runIncrementalSync({
      db,
      apiKey: "free-key",
      targetMunicipality: "Steenwijkerland",
      nowFn: () => fixedNowMs,
      rateLimiter: incLimiter,
      sleepFn: async (ms) => {
        incSleeps.push(ms);
      },
      fetchJson: async (url): Promise<FetchJsonResult> => {
        requestedUrls.push(url);
        callIdx += 1;
        // First call returns HTTP 429 with Retry-After: 2
        if (callIdx === 1) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ "retry-after": "2" }),
            json: async () => ({}),
            text: async () => "Too Many Requests",
          };
        }
        // Second call returns a full 100-item page of identical modified_at timestamps
        if (callIdx === 2) {
          const items = Array.from({ length: 100 }, (_, i) => ({
            id: `inc-${i}`,
            municipality_code: "GM0118",
            title: `Motie ${i}`,
            type: "motie",
            result: "aangenomen",
            meeting_date: "2026-06-12",
            modified_at: "2026-06-12T10:00:00.000Z",
          }));
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ items }),
            text: async () => "",
          };
        }
        // Third call simulates a broken server repeating the exact same items -> loop guard MUST stop!
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            items: [
              {
                id: "inc-0",
                municipality_code: "GM0118",
                title: "Motie 0",
                type: "motie",
                result: "aangenomen",
                meeting_date: "2026-06-12",
                modified_at: "2026-06-12T10:00:00.000Z",
              },
            ],
          }),
          text: async () => "",
        };
      },
    });

    expect(incSleeps).toEqual([2000]);
    expect(requestedUrls[0]).toContain("modified_since=2026-06-10T00%3A00%3A00.000Z");
    expect(requestedUrls[0]).toContain("limit=100");
    expect(requestedUrls[0]).toContain("offset=0");
    expect(incRes.stats.motionsKept).toBe(100);
    expect(incRes.lastModifiedSince).toBe("2026-06-12T10:00:00.000Z");
    expect(incRes.stats.warnings.some((w) => w.includes("geen nieuwe unieke motie-ID's"))).toBe(true);
  });

  it("automatically recovers stale sync runs stuck in 'running' for more than 30 minutes", () => {
    const staleStartedAt = new Date(fixedNowMs - 45 * 60 * 1000).toISOString();
    const freshStartedAt = new Date(fixedNowMs - 5 * 60 * 1000).toISOString();

    db.run(
      `INSERT INTO rk_sync_runs (id, type, status, started_at, progress_stage)
       VALUES ('stale-run', 'bulk', 'running', ?, 'moties')`,
      [staleStartedAt]
    );
    db.run(
      `INSERT INTO rk_sync_runs (id, type, status, started_at, progress_stage)
       VALUES ('fresh-run', 'bulk', 'running', ?, 'gemeenten')`,
      [freshStartedAt]
    );

    const recovered = recoverStaleRaadkijkerSyncRuns(db, 30, fixedNowMs);
    expect(recovered).toBe(1);

    const staleRow = queryAll(db, "SELECT * FROM rk_sync_runs WHERE id = 'stale-run'")[0];
    const freshRow = queryAll(db, "SELECT * FROM rk_sync_runs WHERE id = 'fresh-run'")[0];

    expect(staleRow.status).toBe("failed");
    expect(staleRow.finished_at).toBeTruthy();
    expect(staleRow.error_message).toContain("30 minuten");
    expect(freshRow.status).toBe("running");

    const status = getRaadkijkerStatus({ db, nowFn: () => fixedNowMs, targetMunicipality: "Steenwijkerland" });
    expect(status.targetMunicipality.name).toBe("Steenwijkerland");
    expect(status.counts.syncRuns).toBe(2);
    expect(status.attribution.label).toBe("Bron: RaadKijker");
  });

  it("normalizes quoted/whitespace API keys and distinguishes invalid-key vs Cloudflare HTTP 403 responses", async () => {
    expect(normalizeRaadkijkerApiKey(`  "rk_test123"\r\n `)).toBe("rk_test123");
    expect(normalizeRaadkijkerApiKey(`'rk_test456'`)).toBe("rk_test456");

    db.run(
      `INSERT INTO rk_motions (id, municipality_code, title, type, result, meeting_date)
       VALUES ('541854', '0599', '6. Motie 74 Onderzoek P+R- voorzieningen', 'motie', 'aangenomen', '2026-11-10')`
    );

    const limiter = new RaadkijkerRateLimiter({ maxPerMinute: 40, maxPerDay: 4000, nowFn: () => fixedNowMs });

    const invalidKeyRes = await fetchMotionFullDetails("541854", {
      db,
      apiKey: " 'rk_bad_key' ",
      rateLimiter: limiter,
      fetchJson: async (_url, headers): Promise<FetchJsonResult> => {
        expect(headers["X-API-Key"]).toBe("rk_bad_key");
        return {
          ok: false,
          status: 403,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ detail: "Invalid or revoked API key" }),
          text: async () => JSON.stringify({ detail: "Invalid or revoked API key" }),
        };
      },
    });
    expect(invalidKeyRes.fullTextAvailable).toBe(false);
    expect(invalidKeyRes.error).toContain("HTTP 403");
    expect(invalidKeyRes.error).toContain("weigert RAADKIJKER_API_KEY");

    const cfRes = await fetchMotionFullDetails("541854", {
      db,
      apiKey: "rk_valid_key",
      rateLimiter: limiter,
      fetchJson: async (): Promise<FetchJsonResult> => ({
        ok: false,
        status: 403,
        headers: new Headers({ "content-type": "text/html", "cf-mitigated": "challenge" }),
        json: async () => ({}),
        text: async () => "<html><title>Just a moment...</title></html>",
      }),
    });
    expect(cfRes.fullTextAvailable).toBe(false);
    expect(cfRes.error).toContain("HTTP 403");
    expect(cfRes.error).toContain("Cloudflare");
  });

  it("uses singular /motie/{id} URLs, repairs legacy /moties/ rows in SQLite, and stores bron_document_url", async () => {
    expect(buildRaadkijkerMotionUrl("518481")).toBe("https://raadkijker.nl/motie/518481");
    expect(normalizeRaadkijkerSourceUrl("https://raadkijker.nl/moties/518481")).toBe(
      "https://raadkijker.nl/motie/518481"
    );
    expect(normalizeRaadkijkerSourceUrl("https://www.raadkijker.nl/moties/518481")).toBe(
      "https://raadkijker.nl/motie/518481"
    );

    db.run(
      `INSERT INTO rk_motions (id, municipality_code, title, type, result, meeting_date, source_url)
       VALUES ('518481', '0275', 'M5 VVD – Grip op externe inhuur', 'motie', 'aangenomen', '2026-11-03', 'https://raadkijker.nl/moties/518481')`
    );

    ensureRaadkijkerSchema(db);
    const repaired = queryAll(db, "SELECT source_url FROM rk_motions WHERE id = '518481'")[0];
    expect(repaired.source_url).toBe("https://raadkijker.nl/motie/518481");

    const gemeentenCsv = "code,naam,provincie,inwoners\nGM0275,Rheden,Gelderland,43500\n";
    const motiesCsv =
      "id,gemeente_code,titel,samenvatting,type,uitslag,datum,partij,bron_document_url\n" +
      "518481,GM0275,M5 VVD – Grip op externe inhuur,Beperk externe inhuur,motie,aangenomen,2026-11-03,VVD,https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m5.pdf\n";

    await runBulkSync({
      db,
      nowFn: () => fixedNowMs,
      syncMonths: 12,
      sleepFn: async () => {},
      fetchStream: async (url) => {
        if (url === RAADKIJKER_DUMP_URLS.gemeenten) return gzippedStreamFromCsv(gemeentenCsv);
        if (url === RAADKIJKER_DUMP_URLS.raadsleden) return gzippedStreamFromCsv("id,gemeente_code,naam,partij\n");
        if (url === RAADKIJKER_DUMP_URLS.moties) return gzippedStreamFromCsv(motiesCsv);
        if (url === RAADKIJKER_DUMP_URLS.stemmen) return gzippedStreamFromCsv("motie_id,raadslid_id,stem\n");
        if (url === RAADKIJKER_DUMP_URLS.documenten) return gzippedStreamFromCsv("id,gemeente_code,titel,type,datum\n");
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    const syncedRow = queryAll(db, "SELECT source_url, document_url FROM rk_motions WHERE id = '518481'")[0];
    expect(syncedRow.source_url).toBe("https://raadkijker.nl/motie/518481");
    expect(syncedRow.document_url).toBe(
      "https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m5.pdf"
    );
  });

  it("falls back to API v1 on Cloudflare HTTP 403 and then to direct PDF extraction when both APIs are blocked", async () => {
    const limiter = new RaadkijkerRateLimiter({ maxPerMinute: 40, maxPerDay: 4000, nowFn: () => fixedNowMs });

    // Case 1: API v2 blocked by Cloudflare 403 -> API v1 succeeds with Dutch schema
    db.run(
      `INSERT INTO rk_motions (id, municipality_code, title, type, result, meeting_date, source_url)
       VALUES ('518481', '0275', 'M5 VVD – Grip op externe inhuur', 'motie', 'aangenomen', '2026-11-03', 'https://raadkijker.nl/moties/518481')`
    );

    const v1Urls: string[] = [];
    const v1FallbackRes = await fetchMotionFullDetails("518481", {
      db,
      apiKey: "rk_valid_key",
      rateLimiter: limiter,
      fetchJson: async (url): Promise<FetchJsonResult> => {
        v1Urls.push(url);
        if (url.includes("/api/v2/motions/518481")) {
          return {
            ok: false,
            status: 403,
            headers: new Headers({ "content-type": "text/html", "cf-mitigated": "challenge" }),
            json: async () => ({}),
            text: async () => "<html><title>Just a moment...</title></html>",
          };
        }
        if (url.includes("/api/v1/moties/518481")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({
              id: 518481,
              titel: "M5 VVD – Grip op externe inhuur",
              document_tekst:
                "Constaterende dat de kosten voor externe inhuur stijgen; verzoekt het college een plafond in te stellen.",
              bron_document_url: "https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m5.pdf",
              stemmen_voor: 26,
              stemmen_tegen: 1,
            }),
            text: async () => "",
          };
        }
        throw new Error(`Unexpected URL ${url}`);
      },
    });

    expect(v1Urls.some((u) => u.includes("/api/v2/motions/518481"))).toBe(true);
    expect(v1Urls.some((u) => u.includes("/api/v1/moties/518481"))).toBe(true);
    expect(v1FallbackRes.fullTextAvailable).toBe(true);
    expect(v1FallbackRes.motion?.full_text).toContain("kosten voor externe inhuur");
    expect(v1FallbackRes.motion?.source_url).toBe("https://raadkijker.nl/motie/518481");
    expect(v1FallbackRes.motion?.document_url).toBe(
      "https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m5.pdf"
    );

    // Case 2: Both API v2 and API v1 blocked by Cloudflare 403 -> direct PDF extraction succeeds
    db.run(
      `INSERT INTO rk_motions (id, municipality_code, title, type, result, meeting_date, source_url, document_url)
       VALUES ('518482', '0275', 'M6 – Direct PDF fallback', 'motie', 'aangenomen', '2026-11-03', 'https://raadkijker.nl/moties/518482', 'https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m6.pdf')`
    );

    let pdfRequestedUrl: string | null = null;
    const pdfFallbackRes = await fetchMotionFullDetails("518482", {
      db,
      apiKey: "rk_valid_key",
      rateLimiter: limiter,
      fetchJson: async (): Promise<FetchJsonResult> => ({
        ok: false,
        status: 403,
        headers: new Headers({ "content-type": "text/html", "cf-mitigated": "challenge" }),
        json: async () => ({}),
        text: async () => "<html><title>Just a moment...</title></html>",
      }),
      fetchPdfText: async (docUrl) => {
        pdfRequestedUrl = docUrl;
        return "De raad van de gemeente Rheden, in vergadering bijeen, verzoekt het college grip te houden op externe inhuur.";
      },
    });

    expect(pdfRequestedUrl).toBe("https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m6.pdf");
    expect(pdfFallbackRes.fullTextAvailable).toBe(true);
    expect(pdfFallbackRes.motion?.full_text).toContain("grip te houden op externe inhuur");
    expect(pdfFallbackRes.motion?.source_url).toBe("https://raadkijker.nl/motie/518482");

    // Confirm persisted in SQLite cache
    const cachedRow = queryAll(db, "SELECT full_text, source_url FROM rk_motions WHERE id = '518482'")[0];
    expect(cachedRow.full_text).toContain("grip te houden op externe inhuur");
    expect(cachedRow.source_url).toBe("https://raadkijker.nl/motie/518482");

    // Case 3: Invalid API key 403 must NOT trigger v1 or PDF fallback
    let fallbackCalled = false;
    db.run(
      `INSERT INTO rk_motions (id, municipality_code, title, type, result, meeting_date, document_url)
       VALUES ('518483', '0275', 'M7 – Invalid key test', 'motie', 'aangenomen', '2026-11-03', 'https://fsn1.your-objectstorage.com/woozi-dev/documents/rheden-m7.pdf')`
    );
    const badKeyRes = await fetchMotionFullDetails("518483", {
      db,
      apiKey: "rk_invalid",
      rateLimiter: limiter,
      fetchJson: async (url): Promise<FetchJsonResult> => {
        if (url.includes("/api/v1/")) fallbackCalled = true;
        return {
          ok: false,
          status: 403,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ detail: "Invalid API key" }),
          text: async () => JSON.stringify({ detail: "Invalid API key" }),
        };
      },
      fetchPdfText: async () => {
        fallbackCalled = true;
        return "Should not be called";
      },
    });
    expect(badKeyRes.fullTextAvailable).toBe(false);
    expect(fallbackCalled).toBe(false);
  });
});
