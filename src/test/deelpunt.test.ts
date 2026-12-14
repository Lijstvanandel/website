// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";
import { initDatabase } from "../server/sqliteDatabase.js";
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

describe("Deelpunt (SharePoint Document Library, Real-Time WebSockets & Partner Federation)", () => {
  let server: http.Server;
  let baseUrl: string;
  let wsBaseUrl: string;
  let closeWs: () => void;
  let councilTokenA: string;
  let councilTokenB: string;
  let memberToken: string;
  let prevFedSecret: string | undefined;

  const mockUsers = [
    { id: "u-council-1", username: "raadslid1", name: "Sammy van Andel", role: "raadslid", isActive: true, tokenVersion: 1 },
    { id: "u-council-2", username: "raadslid2", name: "Harald Knegt", role: "raadslid", isActive: true, tokenVersion: 1 },
    { id: "u-member-1", username: "lid1", name: "Gewoon Lid", role: "lid", isActive: true, tokenVersion: 1 },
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
  });

  afterAll(async () => {
    for (const uid of createdDocUids) {
      deleteDeelpuntDocument(uid, { id: "u-council-1", isAdmin: true });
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
});
