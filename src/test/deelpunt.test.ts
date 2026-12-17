// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";
import { initDatabase, getRawSqliteDb, schedulePersist } from "../server/sqliteDatabase.js";
import { createAuthMiddleware, signSessionToken } from "../server/middleware/authMiddleware.js";
import { createDeelpuntRouter } from "../server/routes/deelpuntRoutes.js";
import { attachDeelpuntWebSocketServer } from "../server/deelpuntRealtimeServer.js";
import {
  sanitizeDeelpuntHtml,
  generateDocxBufferFromHtml,
  generatePdfBufferFromHtml,
  createBlankDeelpuntDocx,
  createDeelpuntDocumentFromUpload,
  commitDeelpuntVersion,
  restoreDeelpuntVersion,
  addDeelpuntComment,
  deleteDeelpuntDocument,
  getDeelpuntDocument,
} from "../server/deelpuntService.js";
import { signFederationRequest, clearFederationReplayCacheForTests } from "../server/partnerFederation.js";

const JWT_SECRET = "test-deelpunt-jwt-secret-key-at-least-32-chars";
const FEDERATION_SECRET = "test-deelpunt-federation-secret-at-least-32-chars";

const createdDocUids: string[] = [];
const createdMotionIds: string[] = [];
const seededClusterIds: string[] = [];
const seededMotionRowIds: string[] = [];
const seededMunicipalityCodes: string[] = [];

describe("Deelpunt (SharePoint Document Library, Real-Time WebSockets & Partner Federation)", () => {
  let server: http.Server;
  let baseUrl: string;
  let wsBaseUrl: string;
  let wsGedeeldBaseUrl: string;
  let closeWs: () => void;
  let councilTokenA: string;
  let councilTokenB: string;
  let partnerInvitedToken: string;
  let partnerUninvitedToken: string;
  let memberToken: string;
  let prevFedSecret: string | undefined;

  const mockUsers = [
    { id: "u-council-1", username: "raadslid1", name: "Sammy van Andel", role: "raadslid", isActive: true, tokenVersion: 1 },
    { id: "u-council-2", username: "raadslid2", name: "Harald Knegt", role: "raadslid", isActive: true, tokenVersion: 1 },
    { id: "u-member-1", username: "lid1", name: "Gewoon Lid", role: "lid", isActive: true, tokenVersion: 1 },
    {
      id: "u-partner-invited",
      username: "partner_eh",
      name: "Marjan (Echt Hoogeveen)",
      role: "raadslid",
      partnerSiteId: "echt-hoogeveen",
      partyName: "Echt Hoogeveen",
      isActive: true,
      tokenVersion: 1,
    },
    {
      id: "u-partner-uninvited",
      username: "partner_other",
      name: "Kees (Andere Fractie)",
      role: "raadslid",
      partnerSiteId: "andere-fractie",
      partyName: "Andere Fractie",
      isActive: true,
      tokenVersion: 1,
    },
  ];

  const getDb = () => ({ users: mockUsers });

  beforeAll(async () => {
    prevFedSecret = process.env.PARTNER_FEDERATION_SECRET;
    process.env.PARTNER_FEDERATION_SECRET = FEDERATION_SECRET;
    clearFederationReplayCacheForTests();
    await initDatabase();

    councilTokenA = signSessionToken(mockUsers[0], JWT_SECRET);
    councilTokenB = signSessionToken(mockUsers[1], JWT_SECRET);
    memberToken = signSessionToken(mockUsers[2], JWT_SECRET);
    partnerInvitedToken = signSessionToken(mockUsers[3], JWT_SECRET);
    partnerUninvitedToken = signSessionToken(mockUsers[4], JWT_SECRET);

    const app = express();
    app.use(
      express.json({
        limit: "15mb",
        verify: (req: any, _res, buf) => {
          req.rawBody = buf.toString("utf8");
        },
      })
    );

    const auth = createAuthMiddleware({ getDb, jwtSecret: JWT_SECRET });
    app.use(
      createDeelpuntRouter({
        ...auth,
        getDb,
        jwtSecret: JWT_SECRET,
        resolveRequestOrigin: () => baseUrl || "http://127.0.0.1",
      } as any)
    );

    server = http.createServer(app);
    const wsHandle = attachDeelpuntWebSocketServer(server, { getDb, jwtSecret: JWT_SECRET });
    closeWs = wsHandle.close;

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as any;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws/deelpunt`;
    wsGedeeldBaseUrl = `ws://127.0.0.1:${addr.port}/ws/gedeelde-omgeving`;
  });

  afterAll(async () => {
    for (const uid of createdDocUids) {
      deleteDeelpuntDocument(uid, { id: "u-council-1", isAdmin: true });
    }
    const rawDb = getRawSqliteDb();
    if (rawDb) {
      for (const id of createdMotionIds) {
        rawDb.run("DELETE FROM shared_motion_polls WHERE discussion_id = ?", [id]);
        rawDb.run("DELETE FROM shared_motion_comments WHERE discussion_id = ?", [id]);
        rawDb.run("DELETE FROM shared_motion_revisions WHERE discussion_id = ?", [id]);
        rawDb.run("DELETE FROM shared_motion_discussions WHERE id = ?", [id]);
      }
      for (const cid of seededClusterIds) {
        rawDb.run("DELETE FROM rk_radar_clusters WHERE id = ?", [cid]);
      }
      for (const mid of seededMotionRowIds) {
        rawDb.run("DELETE FROM rk_motions WHERE id = ?", [mid]);
      }
      for (const code of seededMunicipalityCodes) {
        rawDb.run("DELETE FROM rk_municipalities WHERE code = ?", [code]);
      }
      schedulePersist();
    }
    if (closeWs) closeWs();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (prevFedSecret === undefined) {
      delete process.env.PARTNER_FEDERATION_SECRET;
    } else {
      process.env.PARTNER_FEDERATION_SECRET = prevFedSecret;
    }
  });

  it("sanitizes unsafe HTML tags, scripts, event handlers, and javascript: links", () => {
    const dirty = `<h1>Motie</h1><p onclick="alert(1)">Tekst <a href="javascript:alert(2)">bad</a> <a href="https://example.org">ok</a></p><script>evil()</script><iframe src="https://evil.test"></iframe>`;
    const clean = sanitizeDeelpuntHtml(dirty);
    expect(clean).toContain("<h1>Motie</h1>");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<iframe");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("javascript:");
    expect(clean).toContain('href="https://example.org"');
  });

  it("generates valid .docx and .pdf binaries and rejects disguised HTML uploads via magic-byte check", async () => {
    const docxBuf = await generateDocxBufferFromHtml("Motie Woningbouw", "<p>Samenwerking Noordwest.</p>");
    expect(docxBuf[0]).toBe(0x50); // P
    expect(docxBuf[1]).toBe(0x4b); // K (ZIP/OOXML)

    const pdfBuf = await generatePdfBufferFromHtml("Onderzoek Verkeer", "<p>Verkeersveiligheid kern.</p>");
    expect(pdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Attempt uploading HTML disguised as .docx
    const tmpEvil = path.join(os.tmpdir(), `evil_${Date.now()}.docx`);
    fs.writeFileSync(tmpEvil, "<!doctype html><script>alert(1)</script>");
    await expect(
      createDeelpuntDocumentFromUpload({
        tempFilePath: tmpEvil,
        originalFilename: "evil.docx",
        title: "Evil",
        author: { id: "u-council-1", name: "Sammy van Andel" },
      })
    ).rejects.toThrow();
    expect(fs.existsSync(tmpEvil)).toBe(false);

    // Valid PDF upload succeeds
    const tmpPdf = path.join(os.tmpdir(), `valid_${Date.now()}.pdf`);
    fs.writeFileSync(tmpPdf, pdfBuf);
    const uploaded = await createDeelpuntDocumentFromUpload({
      tempFilePath: tmpPdf,
      originalFilename: "Onderzoek_Verkeer.pdf",
      title: "Onderzoek Verkeer",
      category: "onderzoek",
      author: { id: "u-council-1", name: "Sammy van Andel" },
    });
    createdDocUids.push(uploaded.docUid);
    expect(uploaded.fileType).toBe("pdf");
    expect(uploaded.currentVersion).toBe(1);
    expect(uploaded.versions).toHaveLength(1);
  });

  it("supports creating, committing versions, restoring earlier versions, and commenting", async () => {
    const doc = await createBlankDeelpuntDocx({
      title: "Motie Regionale Samenwerking",
      category: "motie",
      initialHtml: "<p>Versie een tekst</p>",
      author: { id: "u-council-1", name: "Sammy van Andel" },
    });
    createdDocUids.push(doc.docUid);
    expect(doc.currentVersion).toBe(1);

    const v2 = await commitDeelpuntVersion({
      docUid: doc.docUid,
      contentHtml: "<p>Versie twee aangepast</p>",
      changeSummary: "Dictum aangescherpt",
      author: { id: "u-council-2", name: "Harald Knegt" },
    });
    expect(v2?.currentVersion).toBe(2);
    expect(v2?.versions).toHaveLength(2);

    const restored = await restoreDeelpuntVersion({
      docUid: doc.docUid,
      versionNumber: 1,
      author: { id: "u-council-1", name: "Sammy van Andel" },
    });
    expect(restored?.currentVersion).toBe(3);
    expect(restored?.contentHtml).toContain("Versie een tekst");

    const cmtRes = addDeelpuntComment({
      docUid: doc.docUid,
      text: "Sterke motie, kunnen wij overnemen in Hoogeveen.",
      sectionQuote: "Versie een tekst",
      author: { id: "u-council-2", name: "Harald Knegt" },
    });
    expect(cmtRes?.comment.text).toContain("Hoogeveen");
    expect(getDeelpuntDocument(doc.docUid)?.comments).toHaveLength(1);
  });

  it("enforces Council/Admin RBAC on /api/deelpunt/* routes", async () => {
    const unauthRes = await fetch(`${baseUrl}/api/deelpunt/documents`);
    expect(unauthRes.status).toBe(401);

    const memberRes = await fetch(`${baseUrl}/api/deelpunt/documents`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberRes.status).toBe(403);

    const councilRes = await fetch(`${baseUrl}/api/deelpunt/documents`, {
      headers: { Authorization: `Bearer ${councilTokenA}` },
    });
    expect(councilRes.status).toBe(200);
    const body = await councilRes.json();
    expect(Array.isArray(body.documents)).toBe(true);
  });

  it("enforces HMAC-SHA256 verification on /api/federation/deelpunt/* and syncs partner documents", async () => {
    const unsignedRes = await fetch(`${baseUrl}/api/federation/deelpunt/documents`);
    expect(unsignedRes.status).toBe(401);

    const partnerDocUid = `echt-hoogeveen_test_${Date.now()}`;
    createdDocUids.push(partnerDocUid);

    const syncPayload = {
      action: "upsert",
      docUid: partnerDocUid,
      document: {
        docUid: partnerDocUid,
        title: "Amendement Sportaccommodaties Hoogeveen",
        description: "Gedeeld vanuit Echt Hoogeveen",
        category: "amendement",
        fileType: "docx",
        originalFilename: "Amendement_Sport.docx",
        uploadedByName: "Harald Knegt",
        uploadedById: "eh-1",
        originSiteId: "echt-hoogeveen",
        originSiteName: "Echt Hoogeveen",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        currentVersion: 1,
        revision: 1,
        contentHtml: "<p>Gedeeld amendement vanuit Hoogeveen.</p><script>alert(1)</script>",
        versions: [
          {
            versionNumber: 1,
            createdAt: new Date().toISOString(),
            authorName: "Harald Knegt",
            authorId: "eh-1",
            originSiteId: "echt-hoogeveen",
            originSiteName: "Echt Hoogeveen",
            changeSummary: "Eerste versie",
            fileType: "docx",
            filename: "Amendement_Sport.docx",
            fileRelPath: "",
            fileSize: 1024,
            contentHtml: "<p>Gedeeld amendement vanuit Hoogeveen.</p>",
            plainText: "Gedeeld amendement vanuit Hoogeveen.",
          },
        ],
        comments: [],
      },
    };

    const bodyString = JSON.stringify(syncPayload);
    const signed = signFederationRequest({
      method: "POST",
      path: "/api/federation/deelpunt/sync",
      bodyString,
      secret: FEDERATION_SECRET,
    });

    const syncRes = await fetch(`${baseUrl}/api/federation/deelpunt/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Partner-Id": "echt-hoogeveen",
        "X-Partner-Name": "Echt Hoogeveen",
        "X-Partner-Base-Url": "https://echthoogeveen.nl",
        "X-Partner-Timestamp": signed.timestamp,
        "X-Partner-Signature": signed.signature,
      },
      body: bodyString,
    });
    expect(syncRes.status).toBe(200);

    const stored = getDeelpuntDocument(partnerDocUid);
    expect(stored).not.toBeNull();
    expect(stored?.originSiteName).toBe("Echt Hoogeveen");
    expect(stored?.contentHtml).not.toContain("<script");
  });

  it("authenticates WebSocket /ws/deelpunt clients, rejects regular members, and broadcasts real-time edits", async () => {
    const collabDoc = await createBlankDeelpuntDocx({
      title: "Gezamenlijke Motie Live Test",
      category: "motie",
      initialHtml: "<p>Starttekst</p>",
      author: { id: "u-council-1", name: "Sammy van Andel" },
    });
    createdDocUids.push(collabDoc.docUid);

    // 1. Regular member must be rejected on upgrade
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsBaseUrl, { headers: { Authorization: `Bearer ${memberToken}` } });
      ws.on("unexpected-response", (_req, res) => {
        expect(res.statusCode).toBe(403);
        resolve();
      });
      ws.on("open", () => {
        ws.close();
        reject(new Error("Regular member should not connect to /ws/deelpunt"));
      });
    });

    // 2. Connect two councilors into the same room and verify live patch broadcast
    const wsA = new WebSocket(wsBaseUrl, { headers: { Authorization: `Bearer ${councilTokenA}` } });
    const wsB = new WebSocket(wsBaseUrl, { headers: { Authorization: `Bearer ${councilTokenB}` } });

    const waitForMessage = (ws: WebSocket, predicate: (msg: any) => boolean) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS message timeout")), 4000);
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(String(raw));
          if (predicate(msg)) {
            clearTimeout(timer);
            ws.off("message", handler);
            resolve(msg);
          }
        };
        ws.on("message", handler);
      });

    await Promise.all([
      new Promise<void>((res) => wsA.once("open", () => res())),
      new Promise<void>((res) => wsB.once("open", () => res())),
    ]);

    wsA.send(JSON.stringify({ type: "room:join", docUid: collabDoc.docUid, mode: "editing" }));
    wsB.send(JSON.stringify({ type: "room:join", docUid: collabDoc.docUid, mode: "editing" }));

    const stateB = await waitForMessage(wsB, (m) => m.type === "doc:state");
    expect(stateB.participants.length).toBeGreaterThanOrEqual(2);

    const patchReceivedByB = waitForMessage(wsB, (m) => m.type === "doc:patch");
    wsA.send(
      JSON.stringify({
        type: "doc:patch",
        contentHtml: "<p>Live bewerkt door Sammy</p><script>xss()</script>",
      })
    );

    const patchMsg = await patchReceivedByB;
    expect(patchMsg.contentHtml).toContain("Live bewerkt door Sammy");
    expect(patchMsg.contentHtml).not.toContain("<script");
    expect(getDeelpuntDocument(collabDoc.docUid)?.contentHtml).toContain("Live bewerkt door Sammy");

    wsA.close();
    wsB.close();
  });

  // ==========================================================================
  // FASE 3: GEDEELDE OMGEVING ALIAS & PARTNERFRACTIE MOTIE-OVERLEG
  // ==========================================================================

  it("exposes /api/gedeelde-omgeving/* as a full backward-compatible alias alongside /api/deelpunt/*", async () => {
    const legacyRes = await fetch(`${baseUrl}/api/deelpunt/documents`, {
      headers: { Authorization: `Bearer ${councilTokenA}` },
    });
    const aliasRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/documents`, {
      headers: { Authorization: `Bearer ${councilTokenA}` },
    });
    expect(legacyRes.status).toBe(200);
    expect(aliasRes.status).toBe(200);

    const legacyBody = await legacyRes.json();
    const aliasBody = await aliasRes.json();
    expect(aliasBody.documents.length).toBe(legacyBody.documents.length);

    const statusAliasRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/partners/status`, {
      headers: { Authorization: `Bearer ${councilTokenA}` },
    });
    expect(statusAliasRes.status).toBe(200);
  });

  it("creates a Motie-overleg from a radar cluster and strictly blocks internal strategy data from leaking to partners", async () => {
    const rawDb = getRawSqliteDb();
    expect(rawDb).not.toBeNull();

    const suffix = `${Date.now()}`;
    const muniCode = `GM99${suffix.slice(-2)}`;
    const motionId = `rk_m_test_${suffix}`;
    const clusterId = `rk_c_test_${suffix}`;
    seededMunicipalityCodes.push(muniCode);
    seededMotionRowIds.push(motionId);
    seededClusterIds.push(clusterId);

    rawDb.run(
      `INSERT OR REPLACE INTO rk_municipalities (code, name, slug, province, population)
       VALUES (?, ?, ?, ?, ?)`,
      [muniCode, "Zwolle", "zwolle", "Overijssel", 132000]
    );
    rawDb.run(
      `INSERT OR REPLACE INTO rk_motions (
         id, municipality_code, title, summary_text, type, result, meeting_date,
         party, full_text, proposers_json, votes_summary_json, source_url, fetched_full_at, raw_updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        motionId,
        muniCode,
        "Motie Starterslening woningbouw gemeente Zwolle",
        "Verruiming starterslening voor jonge inwoners in Zwolle.",
        "Motie",
        "Aangenomen",
        "2026-03-12",
        "Lokaal Zwolle",
        "Constaterende dat:\n- Jonge inwoners in gemeente Zwolle moeilijk een eerste koopwoning vinden.\nOverwegende dat:\n- Een gemeentelijke starterslening in Zwolle doorstroming bevordert.\nVerzoekt het college:\n1. De starterslening in gemeente Zwolle te verruimen naar 50.000 euro.\nEn gaat over tot de orde van de dag.",
        JSON.stringify(["Lokaal Zwolle", "CDA"]),
        JSON.stringify({ votes_for: 34, votes_against: 3 }),
        "https://raadkijker.nl/moties/zwolle-starterslening",
        new Date().toISOString(),
        new Date().toISOString(),
      ]
    );
    rawDb.run(
      `INSERT OR REPLACE INTO rk_radar_clusters (
         id, canonical_title, theme_category, direction_status,
         matched_standpunten_json, local_party_overlaps_json,
         municipality_count, avg_support_pct, cross_party_breadth_score,
         rural_relevance_score, program_match_score, total_score,
         steenwijkerland_status, steenwijkerland_matches_json,
         decision_trace_json, representative_motion_id, motion_ids_json, computed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        clusterId,
        "Starterslening woningbouw gemeente Zwolle",
        "Wonen",
        "groen",
        JSON.stringify([{ standpunt: "INTERNE_STANDPUNT_MATCH_GEHEIM", score: 0.94 }]),
        JSON.stringify([{ party: "INTERNE_PARTIJ_OVERLAP_GEHEIM", overlap: 0.88 }]),
        4,
        91.9,
        85,
        90,
        92,
        89,
        "nieuw",
        JSON.stringify([]),
        JSON.stringify({ vetoCheck: "INTERNE_VETO_TRACE_GEHEIM", gate1: "passed" }),
        motionId,
        JSON.stringify([motionId]),
        new Date().toISOString(),
      ]
    );

    const createRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${councilTokenA}`,
      },
      body: JSON.stringify({
        sourceClusterId: clusterId,
        partnerIds: [{ partnerId: "echt-hoogeveen", partnerName: "Echt Hoogeveen" }],
      }),
    });
    expect(createRes.status).toBe(201);
    const { motion: internalMotion } = await createRes.json();
    createdMotionIds.push(internalMotion.id);

    // Internal creator sees sourceClusterId and auto-generated Dutch starter draft with origin municipality stripped
    expect(internalMotion.sourceClusterId).toBe(clusterId);
    expect(internalMotion.status).toBe("nieuw_uit_radar");
    expect(internalMotion.draftConstaterende).not.toContain("Zwolle");
    expect(internalMotion.draftVerzoekt).toContain("50.000 euro");
    expect(internalMotion.originSummary?.attribution?.label).toBe("Bron: RaadKijker");
    expect(internalMotion.originSummary?.exampleMotions?.[0]?.municipalityName).toBe("Zwolle");

    // Invited partner fetches detail: MUST receive sourceClusterId === null and ZERO leaked internal strategy data
    const partnerRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${internalMotion.id}`, {
      headers: { Authorization: `Bearer ${partnerInvitedToken}` },
    });
    expect(partnerRes.status).toBe(200);
    const partnerJson = await partnerRes.json();
    expect(partnerJson.motion.sourceClusterId).toBeNull();
    expect(partnerJson.motion.originSummary?.sourceUrl).toContain("raadkijker.nl");

    const serializedPartner = JSON.stringify(partnerJson);
    expect(serializedPartner).not.toContain("INTERNE_STANDPUNT_MATCH_GEHEIM");
    expect(serializedPartner).not.toContain("INTERNE_PARTIJ_OVERLAP_GEHEIM");
    expect(serializedPartner).not.toContain("INTERNE_VETO_TRACE_GEHEIM");
    expect(serializedPartner).not.toContain("decision_trace");
    expect(serializedPartner).not.toContain("matched_standpunten");
    expect(serializedPartner).not.toContain("local_party_overlaps");
    expect(serializedPartner).not.toContain(clusterId);

    // Also verify HMAC federation endpoint enforces the exact same privacy boundary
    const fedPath = "/api/federation/gedeelde-omgeving/motions";
    const signedFed = signFederationRequest({
      method: "GET",
      path: fedPath,
      bodyString: "",
      secret: FEDERATION_SECRET,
    });
    const fedRes = await fetch(`${baseUrl}${fedPath}`, {
      headers: {
        "X-Partner-Id": "echt-hoogeveen",
        "X-Partner-Name": "Echt Hoogeveen",
        "X-Partner-Timestamp": signedFed.timestamp,
        "X-Partner-Signature": signedFed.signature,
      },
    });
    expect(fedRes.status).toBe(200);
    const fedBody = await fedRes.json();
    const fedMatch = fedBody.motions.find((m: any) => m.id === internalMotion.id);
    expect(fedMatch).toBeDefined();
    expect(fedMatch.sourceClusterId).toBeNull();
    expect(JSON.stringify(fedMatch)).not.toContain("INTERNE_VETO_TRACE_GEHEIM");
  });

  it("supports partner and local faction polls, section comments with resolve, revision history, and Markdown/TXT export", async () => {
    const createRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${councilTokenA}`,
      },
      body: JSON.stringify({
        title: "Motie Bereikbaarheid Dorpshuizen",
        partnerIds: [
          { partnerId: "echt-hoogeveen", partnerName: "Echt Hoogeveen" },
          { partnerId: "cda-steenwijkerland", partnerName: "CDA Steenwijkerland", type: "local_faction" },
        ],
        draftConstaterende: "- Dorpshuizen vervullen een sleutelrol in de kernen.",
        draftOverwegende: "- Energiekosten zetten de exploitatie onder druk.",
        draftVerzoekt: "1. Een duurzaamheidsfonds voor dorpshuizen open te stellen.",
      }),
    });
    expect(createRes.status).toBe(201);
    const { motion } = await createRes.json();
    createdMotionIds.push(motion.id);

    // 1. Invited partner submits its own poll stance
    const partnerPollRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/poll`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${partnerInvitedToken}`,
      },
      body: JSON.stringify({
        stance: "steunen",
        note: "Wij steunen de kernboodschap van harte.",
      }),
    });
    expect(partnerPollRes.status).toBe(200);
    const partnerPollBody = await partnerPollRes.json();
    expect(partnerPollBody.poll.partyId).toBe("echt-hoogeveen");
    expect(partnerPollBody.poll.stance).toBe("steunen");
    expect(partnerPollBody.pollSummary.steunen).toBe(1);
    expect(partnerPollBody.pollSummary.mee_indienen).toBe(1); // creator auto-seeded
    expect(partnerPollBody.pollSummary.supportiveTotal).toBe(2);

    // 2. Partner MUST NOT spoof another faction's partyId
    const spoofRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/poll`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${partnerInvitedToken}`,
      },
      body: JSON.stringify({
        partyId: "cda-steenwijkerland",
        stance: "geen_steun",
      }),
    });
    expect(spoofRes.status).toBe(403);

    // 3. Internal user records a freely added local faction's poll stance
    const localFactionPollRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/poll`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${councilTokenA}`,
      },
      body: JSON.stringify({
        partyId: "cda-steenwijkerland",
        partyName: "CDA Steenwijkerland",
        stance: "aanpassen_nodig",
        note: "Graag ook sportkantines benoemen in het dictum.",
      }),
    });
    expect(localFactionPollRes.status).toBe(200);
    const localPollBody = await localFactionPollRes.json();
    expect(localPollBody.pollSummary.total).toBe(3);
    expect(localPollBody.pollSummary.aanpassen_nodig).toBe(1);

    // 4. Add section-bound comment and resolve it
    const commentRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/comments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${partnerInvitedToken}`,
      },
      body: JSON.stringify({
        section: "verzoekt",
        body: "Voeg een concrete termijn van 3 maanden toe aan punt 1.",
      }),
    });
    expect(commentRes.status).toBe(201);
    const { comment } = await commentRes.json();
    expect(comment.section).toBe("verzoekt");
    expect(comment.resolved).toBe(false);

    const resolveRes = await fetch(
      `${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/comments/${comment.id}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${councilTokenA}`,
        },
        body: JSON.stringify({ resolved: true }),
      }
    );
    expect(resolveRes.status).toBe(200);
    const { comment: resolvedComment } = await resolveRes.json();
    expect(resolvedComment.resolved).toBe(true);

    // 5. Update draft and status via PATCH -> verify revision history grows
    const patchRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${councilTokenA}`,
      },
      body: JSON.stringify({
        status: "concept_gereed",
        draftVerzoekt: "1. Binnen 3 maanden een duurzaamheidsfonds voor dorpshuizen en sportkantines open te stellen.",
        changeSummary: "Termijn van 3 maanden en sportkantines toegevoegd",
      }),
    });
    expect(patchRes.status).toBe(200);

    const revRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/revisions`, {
      headers: { Authorization: `Bearer ${partnerInvitedToken}` },
    });
    expect(revRes.status).toBe(200);
    const { revisions } = await revRes.json();
    expect(revisions.length).toBeGreaterThanOrEqual(2);
    expect(revisions[0].changeSummary).toContain("3 maanden");

    // 6. Export Markdown and TXT
    const mdRes = await fetch(
      `${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/export?format=markdown`,
      { headers: { Authorization: `Bearer ${councilTokenA}` } }
    );
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("content-type")).toContain("text/markdown");
    const mdText = await mdRes.text();
    expect(mdText).toContain("# MOTIE: Motie Bereikbaarheid Dorpshuizen");
    expect(mdText).toContain("## Constaterende dat:");
    expect(mdText).toContain("sportkantines");

    const txtRes = await fetch(
      `${baseUrl}/api/deelpunt/motions/${motion.id}/export?format=txt`,
      { headers: { Authorization: `Bearer ${partnerInvitedToken}` } }
    );
    expect(txtRes.status).toBe(200);
    expect(txtRes.headers.get("content-type")).toContain("text/plain");
    const txtText = await txtRes.text();
    expect(txtText).toContain("MOTIE: Motie Bereikbaarheid Dorpshuizen");
    expect(txtText).toContain("En gaat over tot de orde van de dag.");
  });

  it("blocks uninvited partner factions with HTTP 403 and streams motion realtime events only to authorized WS clients", async () => {
    const createRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${councilTokenA}`,
      },
      body: JSON.stringify({
        title: "Vertrouwelijk Fractie-overleg Jeugdzorg",
        partnerIds: [{ partnerId: "echt-hoogeveen", partnerName: "Echt Hoogeveen" }],
        draftConstaterende: "- Wachtlijsten in de jeugdzorg lopen op.",
        draftOverwegende: "- Vroegtijdige ondersteuning voorkomt zwaardere zorg.",
        draftVerzoekt: "1. Extra inzet op lokale jeugdteams te realiseren.",
      }),
    });
    expect(createRes.status).toBe(201);
    const { motion } = await createRes.json();
    createdMotionIds.push(motion.id);

    // 1. Uninvited partner cannot see the motion in list and gets 403 on all sub-resources
    const listUninvitedRes = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions`, {
      headers: { Authorization: `Bearer ${partnerUninvitedToken}` },
    });
    expect(listUninvitedRes.status).toBe(200);
    const listUninvited = await listUninvitedRes.json();
    expect(listUninvited.motions.some((m: any) => m.id === motion.id)).toBe(false);

    const detail403 = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}`, {
      headers: { Authorization: `Bearer ${partnerUninvitedToken}` },
    });
    expect(detail403.status).toBe(403);

    const patch403 = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${partnerUninvitedToken}` },
      body: JSON.stringify({ title: "Gekraakt" }),
    });
    expect(patch403.status).toBe(403);

    const poll403 = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/poll`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${partnerUninvitedToken}` },
      body: JSON.stringify({ stance: "geen_steun" }),
    });
    expect(poll403.status).toBe(403);

    const comment403 = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${partnerUninvitedToken}` },
      body: JSON.stringify({ section: "algemeen", body: "Onbevoegd" }),
    });
    expect(comment403.status).toBe(403);

    const rev403 = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/revisions`, {
      headers: { Authorization: `Bearer ${partnerUninvitedToken}` },
    });
    expect(rev403.status).toBe(403);

    const export403 = await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/export`, {
      headers: { Authorization: `Bearer ${partnerUninvitedToken}` },
    });
    expect(export403.status).toBe(403);

    // 2. WebSocket /ws/gedeelde-omgeving authorization + live events
    const waitForMsg = (ws: WebSocket, predicate: (msg: any) => boolean) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("WS motion event timeout")), 4000);
        const handler = (raw: WebSocket.RawData) => {
          const msg = JSON.parse(String(raw));
          if (predicate(msg)) {
            clearTimeout(timer);
            ws.off("message", handler);
            resolve(msg);
          }
        };
        ws.on("message", handler);
      });

    const wsInvited = new WebSocket(wsGedeeldBaseUrl, {
      headers: { Authorization: `Bearer ${partnerInvitedToken}` },
    });
    const wsUninvited = new WebSocket(wsGedeeldBaseUrl, {
      headers: { Authorization: `Bearer ${partnerUninvitedToken}` },
    });

    await Promise.all([
      new Promise<void>((res) => wsInvited.once("open", () => res())),
      new Promise<void>((res) => wsUninvited.once("open", () => res())),
    ]);

    // Uninvited partner trying to join motion room receives error code 403
    const uninvitedErrPromise = waitForMsg(wsUninvited, (m) => m.type === "error");
    wsUninvited.send(JSON.stringify({ type: "motion:join", discussionId: motion.id }));
    const uninvitedErr = await uninvitedErrPromise;
    expect(uninvitedErr.code).toBe(403);

    // Invited partner joins motion room and receives sanitized initial state
    const invitedStatePromise = waitForMsg(wsInvited, (m) => m.type === "motion:state");
    wsInvited.send(JSON.stringify({ type: "motion:join", discussionId: motion.id }));
    const invitedState = await invitedStatePromise;
    expect(invitedState.discussion.id).toBe(motion.id);
    expect(invitedState.discussion.sourceClusterId).toBeNull();

    // Verify live motion:poll_updated broadcast reaches invited partner
    const pollEventPromise = waitForMsg(wsInvited, (m) => m.type === "motion:poll_updated");
    await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/poll`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${councilTokenA}` },
      body: JSON.stringify({ stance: "mee_indienen", note: "Klaar om samen in te dienen" }),
    });
    const pollEvent = await pollEventPromise;
    expect(pollEvent.discussionId).toBe(motion.id);
    expect(pollEvent.pollSummary.mee_indienen).toBe(1);

    // Verify live motion:comment_added and motion:updated reach invited partner (with sourceClusterId: null)
    const commentEventPromise = waitForMsg(wsInvited, (m) => m.type === "motion:comment_added");
    await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${councilTokenA}` },
      body: JSON.stringify({ section: "constaterende", body: "Cijfers gecheckt." }),
    });
    const commentEvent = await commentEventPromise;
    expect(commentEvent.comment.body).toBe("Cijfers gecheckt.");

    const updatedEventPromise = waitForMsg(wsInvited, (m) => m.type === "motion:updated");
    await fetch(`${baseUrl}/api/gedeelde-omgeving/motions/${motion.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${councilTokenA}` },
      body: JSON.stringify({ status: "klaar_voor_indiening" }),
    });
    const updatedEvent = await updatedEventPromise;
    expect(updatedEvent.discussion.status).toBe("klaar_voor_indiening");
    expect(updatedEvent.discussion.sourceClusterId).toBeNull();

    wsInvited.close();
    wsUninvited.close();
  });
});

