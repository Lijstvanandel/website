import { describe, it, expect, beforeAll } from "vitest";
import fs from "fs";
import path from "path";
import express from "express";
import jwt from "jsonwebtoken";
import {
  parseNotubizMemberListHtml,
  parseNotubizMemberProfileHtml,
  parseNotubizMeetingContributionsHtml,
  parseNotubizApiSpeakersAndParties,
  parseNotubizApiEventContributions,
  sliceSrtToVttAndSrt,
  isSamePersonName,
  clipNotubizContributionWithFfmpeg,
  getPendingNotubizClips,
  publishPendingNotubizClip,
  dismissPendingNotubizClip,
  type PendingNotubizClip,
} from "../server/notubizVideoClipperService.js";
import { initDatabase, setKvValue } from "../server/sqliteDatabase.js";
import { createNotubizClipsRouter } from "../server/routes/notubizClipsRoutes.js";
import { createAuthMiddleware } from "../server/middleware/authMiddleware.js";

const PROFILE_FIXTURE = path.resolve(
  process.cwd(),
  "public/assets/aistudio/Harald_Knegt_Echt_Hoogeveen_Gemeente_Hoogeveen_7c15e201.html"
);
const MEETING_FIXTURE = path.resolve(
  process.cwd(),
  "public/assets/aistudio/Vergadering_Raadzaal_26-11-2026_Gemeente_Hoogeveen_415c5238.html"
);

describe("NotuBiz Speaker Contribution Clipper & CC Subtitles", () => {
  beforeAll(async () => {
    await initDatabase();
  });

  it("matches Dutch speaker names across 'Achternaam, Voornaam' and extra spaces", () => {
    expect(isSamePersonName("Rolinka Klooster", "Klooster, Rolinka")).toBe(true);
    expect(isSamePersonName("Harald  Knegt", "Knegt, Harald")).toBe(true);
    expect(isSamePersonName("Mevrouw Rolinka Klooster", "Klooster, Rolinka")).toBe(true);
    expect(isSamePersonName("Harald Knegt", "Rolinka Klooster")).toBe(false);
  });

  it("parses real Hoogeveen member profile HTML (Harald Knegt) and extracts speaking history", () => {
    expect(fs.existsSync(PROFILE_FIXTURE)).toBe(true);
    const html = fs.readFileSync(PROFILE_FIXTURE, "utf-8");

    const parsed = parseNotubizMemberProfileHtml(
      html,
      "https://hoogeveen.raadsinformatie.nl",
      "https://hoogeveen.raadsinformatie.nl/leden/lid/267161/Harald%20%20Knegt"
    );

    expect(parsed.name).toBe("Harald Knegt");
    expect(parsed.partyName).toBe("Echt Hoogeveen");
    expect(parsed.notubizMemberId).toBe("267161");
    expect(parsed.notubizPersonId).toBe("219749");
    expect(parsed.speakingMeetings.length).toBeGreaterThanOrEqual(5);
    expect(parsed.speakingMeetings[0].meetingId).toBe("1562198");
    expect(parsed.speakingMeetings[0].date).toBe("2026-11-19");
    expect(parsed.speakingMeetings[0].url).not.toContain("person_id=");
  });

  it("parses real Hoogeveen meeting HTML (26-11-2026) and extracts MP4, SRT, and Rolinka Klooster's debate contribution", () => {
    expect(fs.existsSync(MEETING_FIXTURE)).toBe(true);
    const html = fs.readFileSync(MEETING_FIXTURE, "utf-8");

    const parsed = parseNotubizMeetingContributionsHtml(
      html,
      "https://hoogeveen.raadsinformatie.nl/vergadering/1565069/Raadsavond%20raadzaal%2026-11-2026",
      [
        {
          id: "nb-lid-267155",
          name: "Rolinka Klooster",
          partyName: "Echt Hoogeveen",
          fractielidId: "fl-rolinka",
          enabled: true,
        },
      ],
      {
        minDurationSec: 15,
        portalBaseUrl: "https://hoogeveen.raadsinformatie.nl",
        configuredPartyName: "Echt Hoogeveen",
      }
    );

    expect(parsed.meetingId).toBe("1565069");
    expect(parsed.meetingDate).toBe("2026-11-26");
    expect(parsed.sourceVideoUrl).toBe(
      "https://hoogeveen.raadsinformatie.nl/media/download/S_2611202601-HOOGEVEEN-RAA_2026.11.26_222548.mp4"
    );
    expect(parsed.sourceSubtitlesUrl).toBe(
      "https://hoogeveen.raadsinformatie.nl/media/subtitles/S_2611202601-HOOGEVEEN-RAA_2026_11_26_222548.srt"
    );

    // Procedural 4s turn (si_34197384) and 13s turn (si_34200951) are filtered out when minDurationSec=15
    expect(parsed.skippedShortCount).toBeGreaterThanOrEqual(1);
    expect(parsed.contributions.length).toBeGreaterThanOrEqual(1);

    const apvTurn = parsed.contributions.find((c) => c.speakerIndexId === "34200408");
    expect(apvTurn).toBeDefined();
    expect(apvTurn?.speakerName).toBe("Rolinka Klooster");
    expect(apvTurn?.speakerParty).toBe("Echt Hoogeveen");
    expect(apvTurn?.fractielidId).toBe("fl-rolinka");
    expect(apvTurn?.agendaItemTitle).toBe("Wijziging APV");
    expect(apvTurn?.startOffset).toBe(6070);
    expect(apvTurn?.endOffset).toBe(6195);
    expect(apvTurn?.durationSec).toBe(125);
    expect(apvTurn?.transcriptExcerpt.toLowerCase()).toContain("klooster");
  });

  it("parses NotuBiz /leden overview HTML and highlights own-party members & local fractieleden matches", () => {
    const sampleLedenHtml = `
      <section class="party_group">
        <h2>Echt Hoogeveen</h2>
        <ul>
          <li><a href="/leden/lid/267161/Harald%20%20Knegt"><span class="name">Harald  Knegt</span></a></li>
          <li><a href="/leden/lid/267155/Rolinka%20Klooster"><span class="name">Klooster, Rolinka</span></a></li>
        </ul>
      </section>
      <section class="party_group">
        <h2>CDA</h2>
        <ul>
          <li><a href="/leden/lid/267199/Jan%20Jansen"><span class="name">Jan Jansen</span></a></li>
        </ul>
      </section>
    `;

    const speakers = parseNotubizMemberListHtml(
      sampleLedenHtml,
      "https://hoogeveen.raadsinformatie.nl",
      "Echt Hoogeveen",
      [{ id: "fl-1", name: "Harald Knegt" }]
    );

    expect(speakers.length).toBe(3);
    expect(speakers[0].matchesConfiguredParty).toBe(true);
    expect(speakers[1].matchesConfiguredParty).toBe(true);
    expect(speakers[2].matchesConfiguredParty).toBe(false);

    const harald = speakers.find((s) => s.notubizMemberId === "267161");
    expect(harald?.name).toBe("Harald Knegt");
    expect(harald?.suggestedFractielidId).toBe("fl-1");
  });

  it("parses official NotuBiz API /parties + /speakers JSON without Cloudflare and deduplicates multiple speaker IDs per person", () => {
    const samplePartiesJson = {
      parties: [
        {
          party: [
            {
              name: "Echt Hoogeveen",
              "@attributes": { id: 2879, active: 1 },
              members: [
                {
                  member: [
                    { fullname: "Rolinka Klooster", "@attributes": { id: 219747 } },
                    { fullname: "Harald  Knegt", "@attributes": { id: 219749 } },
                  ],
                },
              ],
            },
            {
              name: "CDA",
              "@attributes": { id: 1001, active: 1 },
              members: [{ member: { fullname: "Jan Jansen", "@attributes": { id: 300100 } } }],
            },
          ],
        },
      ],
    };

    const sampleSpeakersJson = {
      speakers: {
        speaker: [
          {
            firstname: "Rolinka",
            lastname: "Klooster",
            function: "Fractievoorzitter",
            photo: "https://assets.notubiz.nl/pasfotos/rolinka-old.jpg",
            "@attributes": { id: 267155, person_id: 219747, active: 1, last_modified: "2026-06-03 12:53:23" },
          },
          {
            firstname: "Rolinka",
            lastname: "Klooster",
            function: "Fractievoorzitter",
            photo: "https://assets.notubiz.nl/pasfotos/rolinka-new.jpg",
            "@attributes": { id: 271404, person_id: 219747, active: 1, last_modified: "2026-07-02 11:21:24" },
          },
          {
            firstname: "Harald ",
            lastname: "Knegt",
            function: "Raadslid",
            photo: "https://assets.notubiz.nl/pasfotos/harald.jpg",
            "@attributes": { id: 269513, person_id: 219749, active: 1, last_modified: "2026-07-02 11:21:32" },
          },
        ],
      },
    };

    const speakers = parseNotubizApiSpeakersAndParties(
      samplePartiesJson,
      sampleSpeakersJson,
      "https://hoogeveen.raadsinformatie.nl",
      "Echt Hoogeveen",
      [{ id: "fl-rolinka", name: "Rolinka Klooster" }]
    );

    expect(speakers.length).toBe(3);
    expect(speakers[0].matchesConfiguredParty).toBe(true);
    expect(speakers[1].matchesConfiguredParty).toBe(true);
    expect(speakers[2].matchesConfiguredParty).toBe(false);

    const rolinka = speakers.find((s) => s.notubizPersonId === "219747");
    expect(rolinka?.name).toBe("Rolinka Klooster");
    expect(rolinka?.notubizSpeakerId).toBe("271404");
    expect(rolinka?.photoUrl).toBe("https://assets.notubiz.nl/pasfotos/rolinka-new.jpg");
    expect(rolinka?.suggestedFractielidId).toBe("fl-rolinka");

    const harald = speakers.find((s) => s.notubizPersonId === "219749");
    expect(harald?.name).toBe("Harald Knegt");
    expect(harald?.partyName).toBe("Echt Hoogeveen");
  });

  it("parses official NotuBiz API /events/{id} + /media JSON into exact HLS stream, API SRT URL, and derived speaker end offsets", () => {
    const sampleEventJson = {
      event: [
        {
          "@attributes": { id: 1565069 },
          title: "Raadsavond raadzaal 26-11-2026",
          url: "http://hoogeveen.raadsinformatie.nl/vergadering/1565069",
          start_dates: { start_date: { "@attributes": { date: "2026-11-26", time: "19:30" } } },
          media: {
            video: [
              {
                filename: "S_2611202601-HOOGEVEEN-RAA.mp4",
                httpstreamer: "http://wowza1.notubiz.nl/nbvod/_definst_",
                httpstreamname: "Hoogeveen/bestanden/S_2611202601-HOOGEVEEN-RAA.mp4/playlist.m3u8",
              },
            ],
          },
          speakers: {
            speaker: [
              {
                name: "Klooster, Rolinka",
                party: { name: "Echt Hoogeveen" },
                "@attributes": { id: 267155 },
              },
              {
                name: "Voorzitter",
                party: { name: "" },
                "@attributes": { id: 245591 },
              },
            ],
          },
          agenda: {
            agendaitem: [
              {
                title: "7 Wijziging APV",
                report: "<p>Mevrouw Klooster (Echt Hoogeveen): Wij steunen dit voorstel voor Wolfsbos.</p>",
                "@attributes": { id: 10822636, start_offset: 6000, end_offset: 6220 },
                speaker_indexation: {
                  speaker_index: [
                    { "@attributes": { id: 34200400, speaker_id: 267155, start_time: 6010 } },
                    { "@attributes": { id: 34200401, speaker_id: 245591, start_time: 6015 } },
                    { "@attributes": { id: 34200408, speaker_id: 267155, start_time: 6070 } },
                    { "@attributes": { id: 34200409, speaker_id: 245591, start_time: 6185 } },
                  ],
                },
              },
            ],
          },
        },
      ],
    };

    const sampleMediaJson = {
      media: [
        {
          id: 407127,
          media_type: "video",
          download_url: "api.notubiz.nl/media/download?folder=Hoogeveen&file=S_2611202601-HOOGEVEEN-RAA.mp4",
          subtitles_url: "api.notubiz.nl/media/subtitles?folder=Hoogeveen&file=S_2611202601-HOOGEVEEN-RAA.srt",
        },
      ],
    };

    const parsed = parseNotubizApiEventContributions(
      sampleEventJson,
      sampleMediaJson,
      [
        {
          id: "nb-spk-271404",
          name: "Rolinka Klooster",
          partyName: "Echt Hoogeveen",
          notubizSpeakerId: "271404", // different speaker_id from another committee — matches via name + party!
          fractielidId: "fl-rolinka",
          enabled: true,
        },
      ],
      { minDurationSec: 15, portalBaseUrl: "https://hoogeveen.raadsinformatie.nl", configuredPartyName: "Echt Hoogeveen" }
    );

    expect(parsed.meetingId).toBe("1565069");
    expect(parsed.meetingDate).toBe("2026-11-26");
    expect(parsed.sourceVideoUrl).toBe(
      "https://wowza1.notubiz.nl/nbvod/_definst_/Hoogeveen/bestanden/S_2611202601-HOOGEVEEN-RAA.mp4/playlist.m3u8"
    );
    expect(parsed.fallbackVideoUrl).toBe(
      "https://api.notubiz.nl/media/download?folder=Hoogeveen&file=S_2611202601-HOOGEVEEN-RAA.mp4"
    );
    expect(parsed.sourceSubtitlesUrl).toBe(
      "https://api.notubiz.nl/media/subtitles?folder=Hoogeveen&file=S_2611202601-HOOGEVEEN-RAA.srt"
    );
    // 5s turn (6010->6015) skipped as too short; 115s turn (6070->6185) kept!
    expect(parsed.skippedShortCount).toBe(1);
    expect(parsed.contributions.length).toBe(1);
    expect(parsed.contributions[0].speakerIndexId).toBe("34200408");
    expect(parsed.contributions[0].startOffset).toBe(6070);
    expect(parsed.contributions[0].endOffset).toBe(6185);
    expect(parsed.contributions[0].durationSec).toBe(115);
    expect(parsed.contributions[0].agendaItemTitle).toBe("Wijziging APV");
    expect(parsed.contributions[0].transcriptExcerpt).toContain("Wolfsbos");
  });

  it("slices SRT subtitles to exact clip window and shifts timestamps cleanly to WebVTT", () => {
    const sampleSrt = [
      "1",
      "01:41:05,000 --> 01:41:08,500",
      "Dit hoort bij de vorige spreker.",
      "",
      "2",
      "01:41:10,200 --> 01:41:14,750",
      "Dank u wel, voorzitter.",
      "Namens Echt Hoogeveen steunen wij dit voorstel.",
      "",
      "3",
      "01:41:15,000 --> 01:41:20,000",
      "Vooral voor bewoners in Wolfsbos is dit één grote verbetering.",
      "",
      "4",
      "01:43:30,000 --> 01:43:35,000",
      "Dit valt buiten het fragment.",
    ].join("\n");

    // 01:41:09 = 6069s, 01:41:25 = 6085s
    const sliced = sliceSrtToVttAndSrt(sampleSrt, 6069, 6085);

    expect(sliced.cueCount).toBe(2);
    expect(sliced.vtt.startsWith("WEBVTT")).toBe(true);
    expect(sliced.vtt).toContain("00:00:01.200 --> 00:00:05.750");
    expect(sliced.vtt).toContain("00:00:06.000 --> 00:00:11.000");
    expect(sliced.vtt).toContain("één grote verbetering");
    expect(sliced.vtt).not.toContain("vorige spreker");
    expect(sliced.vtt).not.toContain("buiten het fragment");
    expect(sliced.srt).toContain("00:00:01,200 --> 00:00:05,750");
    expect(sliced.plainText).toContain("Namens Echt Hoogeveen");
  });

  it("blocks SSRF / non-official URLs in clipNotubizContributionWithFfmpeg before executing ffmpeg", async () => {
    await expect(
      clipNotubizContributionWithFfmpeg({
        clipId: "test-ssrf-1",
        sourceVideoUrl: "http://169.254.169.254/latest/meta-data/",
        clipStartSec: 10,
        clipEndSec: 30,
      })
    ).rejects.toThrow(/toegestane officiële NotuBiz-domeinen/i);

    await expect(
      clipNotubizContributionWithFfmpeg({
        clipId: "test-ssrf-2",
        sourceVideoUrl: "https://evil.example.com/stream.mp4",
        clipStartSec: 10,
        clipEndSec: 30,
      })
    ).rejects.toThrow(/toegestane officiële NotuBiz-domeinen/i);
  });

  it("publishes a pending NotuBiz clip into db.videos with wijkSlug, standpunt & subtitleUrl and cleans up via dismiss", async () => {
    const samplePending: PendingNotubizClip = {
      id: "nbclip-test-pub-1",
      status: "pending",
      speakerIndexId: "si-test-9991",
      speakerId: "267155",
      speakerName: "Rolinka Klooster",
      speakerParty: "Echt Hoogeveen",
      trackedSpeakerId: "nb-lid-267155",
      fractielidId: "fl-rolinka",
      meetingId: "1565069",
      meetingTitle: "Raadsavond raadzaal 26-11-2026",
      meetingDate: "2026-11-26",
      meetingUrl: "https://hoogeveen.raadsinformatie.nl/vergadering/1565069",
      agendaItemId: "10822636",
      agendaItemTitle: "Wijziging APV",
      suggestedTitle: "Wijziging APV",
      suggestedDescription: "Bijdrage over de APV.",
      suggestedWijkSlug: "wolfsbos",
      startOffset: 6070,
      endOffset: 6195,
      clipStartSec: 6069,
      clipEndSec: 6197,
      durationSec: 128,
      sourceVideoUrl: "https://hoogeveen.raadsinformatie.nl/media/download/test.mp4",
      sourceSubtitlesUrl: "https://hoogeveen.raadsinformatie.nl/media/subtitles/test.srt",
      localVideoUrl: "/uploads/videos/test-sample.mp4",
      subtitleUrl: "/uploads/videos/test-sample.vtt",
      subtitleCueCount: 18,
      subtitlesPlainText: "Dank u wel voorzitter...",
      burnedSubtitles: false,
      clipError: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const existingBefore = getPendingNotubizClips({ includeAll: true });
    setKvValue("notubizPendingClips", [samplePending, ...existingBefore.filter((c) => c.id !== samplePending.id)]);

    const mockDb: any = { videos: [], fractieleden: [{ id: "fl-rolinka", name: "Rolinka Klooster" }] };
    let savedCount = 0;

    const { video, clip } = await publishPendingNotubizClip(
      samplePending.id,
      {
        title: "Wijziging APV voor leefbare wijken",
        description: "Inbreng van Rolinka Klooster namens Echt Hoogeveen.",
        wijkSlug: "wolfsbos",
        hoofdstukNr: 2,
        standpuntNr: 1,
        standpuntTitel: "Veilige buurten",
        fractieledenIds: ["fl-rolinka"],
      },
      {
        getDb: () => mockDb,
        saveDb: () => {
          savedCount++;
        },
      }
    );

    expect(savedCount).toBe(1);
    expect(clip.status).toBe("published");
    expect(video.title).toBe("Wijziging APV voor leefbare wijken");
    expect(video.wijkSlug).toBe("wolfsbos");
    expect(video.hoofdstukNr).toBe(2);
    expect(video.standpuntNr).toBe(1);
    expect(video.subtitleUrl).toBe("/uploads/videos/test-sample.vtt");
    expect(video.videoUrl).toBe("/uploads/videos/test-sample.mp4");
    expect(mockDb.videos.length).toBe(1);

    // Clean up test record from KV so live DB remains spotless
    const delRes = dismissPendingNotubizClip(samplePending.id);
    expect(delRes.deleted).toBe(true);
    setKvValue("notubizPendingClips", existingBefore);
  });

  it("enforces admin/board RBAC on /api/admin/notubiz-clips endpoints", async () => {
    const JWT_SECRET = "test-secret-notubiz-clips-1234567890";
    const mockDb: any = {
      users: [
        { id: "u-member", username: "member", role: "member" },
        { id: "u-admin", username: "admin", role: "admin" },
      ],
      videos: [],
    };
    const auth = createAuthMiddleware({ getDb: () => mockDb, jwtSecret: JWT_SECRET });
    const app = express();
    app.use(express.json());
    app.use(
      createNotubizClipsRouter({
        getDb: () => mockDb,
        saveDb: () => {},
        requireAuth: auth.requireAuth,
        requireBoardOrAdmin: auth.requireBoardOrAdmin,
      } as any)
    );

    const server = await new Promise<import("http").Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Unauthenticated -> 401
      const unauth = await fetch(`${base}/api/admin/notubiz-clips`);
      expect(unauth.status).toBe(401);

      // Regular member -> 403
      const memberToken = jwt.sign({ id: "u-member", username: "member", role: "member" }, JWT_SECRET);
      const memberRes = await fetch(`${base}/api/admin/notubiz-clips`, {
        headers: { Authorization: `Bearer ${memberToken}` },
      });
      expect(memberRes.status).toBe(403);

      // Admin -> 200
      const adminToken = jwt.sign({ id: "u-admin", username: "admin", role: "admin" }, JWT_SECRET);
      const adminRes = await fetch(`${base}/api/admin/notubiz-clips`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      expect(adminRes.status).toBe(200);
      const body = await adminRes.json();
      expect(Array.isArray(body.clips)).toBe(true);
    } finally {
      server.close();
    }
  });
});
