import type http from "http";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { WebSocketServer, WebSocket } from "ws";
import { parseCookieHeader, SESSION_COOKIE_NAME } from "./middleware/authMiddleware.js";
import { getOwnSiteIdentity } from "./partnerFederation.js";
import {
  applyLiveDeelpuntContentPatch,
  getDeelpuntDocument,
  pushDeelpuntChangeToPartners,
  registerDeelpuntRealtimeNotifier,
  type DeelpuntSyncEvent,
} from "./deelpuntService.js";

const ALLOWED_COUNCIL_ROLES = new Set([
  "admin",
  "key-user",
  "raadslid",
  "fractielid",
  "voorzitter",
  "bestuur",
  "secretaris",
  "penningmeester",
]);

const PRESENCE_PALETTE = [
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
  "#f97316",
  "#6366f1",
];

interface AuthedUserInfo {
  id: string;
  name: string;
  role: string;
  partyName: string;
  color: string;
}

interface DeelpuntWsClient {
  ws: WebSocket;
  clientId: string;
  user: AuthedUserInfo | null;
  docUid: string | null;
  mode: "viewing" | "editing";
  joinedAt: string;
  authTimer?: ReturnType<typeof setTimeout>;
}

export interface DeelpuntWsServerOptions {
  getDb: () => any;
  jwtSecret: string;
}

function pickUserColor(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    hash = (hash * 31 + userId.charCodeAt(i)) >>> 0;
  }
  return PRESENCE_PALETTE[hash % PRESENCE_PALETTE.length];
}

function verifyCouncilToken(
  token: string,
  deps: DeelpuntWsServerOptions
): { ok: true; user: AuthedUserInfo } | { ok: false; code: number; reason: string } {
  if (!token || token === "null" || token === "undefined") {
    return { ok: false, code: 4401, reason: "Geen geldig sessietoken" };
  }
  try {
    const decoded: any = jwt.verify(token, deps.jwtSecret, { algorithms: ["HS256"] });
    if (decoded?.purpose === "2fa_challenge" || (decoded?.purpose && decoded.purpose !== "session")) {
      return { ok: false, code: 4401, reason: "Ongeldig tokentype" };
    }
    const db = deps.getDb();
    const user =
      decoded?.id !== undefined && decoded?.id !== null && String(decoded.id).trim() !== ""
        ? (db.users || []).find((u: any) => String(u.id) === String(decoded.id))
        : null;
    if (!user || user.isActive === false) {
      return { ok: false, code: 4401, reason: "Account inactief of niet gevonden" };
    }
    const currentTokenVersion = Number(user.tokenVersion || 1);
    const tokenVersion = Number(decoded.tv || 1);
    if (tokenVersion !== currentTokenVersion) {
      return { ok: false, code: 4401, reason: "Sessie ingetrokken" };
    }
    if (!ALLOWED_COUNCIL_ROLES.has(String(user.role || "").toLowerCase().trim())) {
      return { ok: false, code: 4403, reason: "Alleen toegankelijk voor raadsleden, fractieleden of bestuur" };
    }
    const own = getOwnSiteIdentity();
    return {
      ok: true,
      user: {
        id: String(user.id),
        name: String(user.name || user.username || "Raadslid"),
        role: String(user.role),
        partyName: own.siteName,
        color: pickUserColor(String(user.id)),
      },
    };
  } catch {
    return { ok: false, code: 4401, reason: "Sessie verlopen of ongeldig" };
  }
}

function safeSend(ws: WebSocket, payload: any): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // ignore broken pipe
    }
  }
}

export function attachDeelpuntWebSocketServer(
  httpServer: http.Server,
  deps: DeelpuntWsServerOptions
): { wss: WebSocketServer; broadcastRoomEvent: (docUid: string, event: any) => void; close: () => void } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 }); // 1 MB max WS frame
  const rooms = new Map<string, Set<DeelpuntWsClient>>();
  const partnerPushTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const getRoomPresence = (docUid: string) => {
    const members = rooms.get(docUid);
    if (!members) return [];
    return Array.from(members)
      .filter((c) => c.user)
      .map((c) => ({
        clientId: c.clientId,
        userId: c.user!.id,
        name: c.user!.name,
        partyName: c.user!.partyName,
        color: c.user!.color,
        mode: c.mode,
        joinedAt: c.joinedAt,
      }));
  };

  const broadcastToRoom = (docUid: string, payload: any, excludeClientId?: string) => {
    const members = rooms.get(docUid);
    if (!members || members.size === 0) return;
    for (const member of members) {
      if (excludeClientId && member.clientId === excludeClientId) continue;
      safeSend(member.ws, payload);
    }
  };

  const leaveCurrentRoom = (client: DeelpuntWsClient) => {
    if (!client.docUid) return;
    const prevUid = client.docUid;
    client.docUid = null;
    const set = rooms.get(prevUid);
    if (set) {
      set.delete(client);
      if (set.size === 0) {
        rooms.delete(prevUid);
      } else {
        broadcastToRoom(prevUid, {
          type: "presence:update",
          docUid: prevUid,
          participants: getRoomPresence(prevUid),
        });
      }
    }
  };

  const schedulePartnerLivePush = (docUid: string) => {
    const existing = partnerPushTimers.get(docUid);
    if (existing) clearTimeout(existing);
    const t = setTimeout(() => {
      partnerPushTimers.delete(docUid);
      const doc = getDeelpuntDocument(docUid);
      if (doc && doc.shareWithPartners) {
        void pushDeelpuntChangeToPartners("live_patch", doc, { includeCurrentBinary: false });
      }
    }, 1500);
    partnerPushTimers.set(docUid, t);
  };

  const broadcastRoomEvent = (docUid: string, event: any) => {
    broadcastToRoom(docUid, event);
  };

  // Wire REST & Partner Federation mutations straight into active WebSocket rooms
  registerDeelpuntRealtimeNotifier((event: DeelpuntSyncEvent) => {
    if (event.type === "doc:updated" && event.payload?.doc) {
      broadcastToRoom(event.docUid, {
        type: "doc:patch",
        docUid: event.docUid,
        contentHtml: event.payload.doc.contentHtml,
        revision: event.payload.doc.revision,
        currentVersion: event.payload.doc.currentVersion,
        updatedAt: event.payload.doc.updatedAt,
        editorName: event.payload.doc.lastEditedByName,
        editorSite: event.payload.doc.lastEditedBySite,
        senderClientId: "__server__",
      });
    } else if (event.type === "doc:version" && event.payload?.doc) {
      broadcastToRoom(event.docUid, {
        type: "doc:version",
        docUid: event.docUid,
        doc: event.payload.doc,
        version: event.payload.version,
      });
    } else if (event.type === "doc:comment" && event.payload?.comment) {
      broadcastToRoom(event.docUid, {
        type: "doc:comment",
        docUid: event.docUid,
        comment: event.payload.comment,
      });
    } else if (event.type === "doc:comment_deleted" && event.payload?.commentId) {
      broadcastToRoom(event.docUid, {
        type: "doc:comment_deleted",
        docUid: event.docUid,
        commentId: event.payload.commentId,
      });
    } else if (event.type === "doc:deleted") {
      broadcastToRoom(event.docUid, {
        type: "doc:deleted",
        docUid: event.docUid,
      });
    }
  });

  const handleUpgrade = (req: http.IncomingMessage, socket: any, head: Buffer) => {
    let pathname = "";
    try {
      const parsed = new URL(req.url || "/", "http://localhost");
      pathname = parsed.pathname;
    } catch {
      return;
    }
    if (pathname !== "/ws/deelpunt") {
      return; // Leave other upgrade paths (if any) untouched
    }

    // Attempt immediate authentication from Authorization header or HttpOnly session cookie
    let initialUser: AuthedUserInfo | null = null;
    const authHeader = req.headers?.authorization;
    let rawToken: string | undefined;
    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      rawToken = authHeader.slice(7).trim();
    } else {
      const cookies = parseCookieHeader(req.headers?.cookie);
      if (cookies[SESSION_COOKIE_NAME]) {
        rawToken = cookies[SESSION_COOKIE_NAME].trim();
      }
    }

    if (rawToken) {
      const check = verifyCouncilToken(rawToken, deps);
      if (!check.ok) {
        const status = check.code === 4403 ? "403 Forbidden" : "401 Unauthorized";
        socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
      initialUser = check.user;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req, initialUser);
    });
  };

  httpServer.on("upgrade", handleUpgrade);

  wss.on("connection", (ws: WebSocket, _req: http.IncomingMessage, initialUser: AuthedUserInfo | null) => {
    const client: DeelpuntWsClient = {
      ws,
      clientId: `ws_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
      user: initialUser,
      docUid: null,
      mode: "viewing",
      joinedAt: new Date().toISOString(),
    };

    if (client.user) {
      safeSend(ws, {
        type: "auth:ok",
        clientId: client.clientId,
        user: client.user,
      });
    } else {
      // Allow 5 seconds for first-message `{ type: "auth", token }` (never in URL query string)
      client.authTimer = setTimeout(() => {
        if (!client.user) {
          ws.close(4401, "Authenticatie vereist");
        }
      }, 5000);
    }

    ws.on("message", (rawData) => {
      let msg: any;
      try {
        msg = JSON.parse(String(rawData || "{}"));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== "string") return;

      // 1. First-message authentication fallback
      if (msg.type === "auth") {
        if (client.authTimer) {
          clearTimeout(client.authTimer);
          client.authTimer = undefined;
        }
        const check = verifyCouncilToken(String(msg.token || ""), deps);
        if (!check.ok) {
          safeSend(ws, { type: "auth:error", error: check.reason });
          ws.close(check.code, check.reason);
          return;
        }
        client.user = check.user;
        safeSend(ws, {
          type: "auth:ok",
          clientId: client.clientId,
          user: client.user,
        });
        return;
      }

      if (!client.user) {
        safeSend(ws, { type: "error", error: "Niet geauthenticeerd" });
        ws.close(4401, "Authenticatie vereist");
        return;
      }

      // 2. Heartbeat ping
      if (msg.type === "ping") {
        safeSend(ws, { type: "pong", ts: Date.now() });
        return;
      }

      // 3. Join document room
      if (msg.type === "room:join") {
        const docUid = String(msg.docUid || "").trim();
        if (!docUid) return;
        const doc = getDeelpuntDocument(docUid);
        if (!doc) {
          safeSend(ws, { type: "error", error: "Document niet gevonden" });
          return;
        }
        leaveCurrentRoom(client);
        client.docUid = docUid;
        client.mode = msg.mode === "editing" ? "editing" : "viewing";
        if (!rooms.has(docUid)) {
          rooms.set(docUid, new Set());
        }
        rooms.get(docUid)!.add(client);

        // Send authoritative document snapshot to the joining client
        safeSend(ws, {
          type: "doc:state",
          docUid,
          clientId: client.clientId,
          contentHtml: doc.contentHtml,
          revision: doc.revision,
          currentVersion: doc.currentVersion,
          updatedAt: doc.updatedAt,
          lastEditedByName: doc.lastEditedByName,
          lastEditedBySite: doc.lastEditedBySite,
          participants: getRoomPresence(docUid),
        });

        // Broadcast updated presence list to the whole room
        broadcastToRoom(docUid, {
          type: "presence:update",
          docUid,
          participants: getRoomPresence(docUid),
        });
        return;
      }

      // 4. Switch viewing / editing presence mode
      if (msg.type === "presence:mode" && client.docUid) {
        client.mode = msg.mode === "editing" ? "editing" : "viewing";
        broadcastToRoom(client.docUid, {
          type: "presence:update",
          docUid: client.docUid,
          participants: getRoomPresence(client.docUid),
        });
        return;
      }

      // 5. Real-time collaborative document content patch
      if (msg.type === "doc:patch" && client.docUid) {
        if (typeof msg.contentHtml !== "string") return;
        const own = getOwnSiteIdentity();
        const updated = applyLiveDeelpuntContentPatch(client.docUid, msg.contentHtml, {
          id: client.user.id,
          name: client.user.name,
          siteId: own.siteId,
          siteName: own.siteName,
          siteUrl: own.baseUrl,
        });
        if (!updated) return;

        // Acknowledge revision back to sender
        safeSend(ws, {
          type: "doc:ack",
          docUid: updated.docUid,
          revision: updated.revision,
          updatedAt: updated.updatedAt,
        });

        // Broadcast sanitized authoritative patch to all OTHER collaborators in the room
        broadcastToRoom(
          updated.docUid,
          {
            type: "doc:patch",
            docUid: updated.docUid,
            contentHtml: updated.contentHtml,
            revision: updated.revision,
            currentVersion: updated.currentVersion,
            updatedAt: updated.updatedAt,
            editorName: updated.lastEditedByName,
            editorSite: updated.lastEditedBySite,
            senderClientId: client.clientId,
          },
          client.clientId
        );

        // Debounced cross-site sync to partner sites (OSL <-> Echt Hoogeveen)
        if (updated.shareWithPartners) {
          schedulePartnerLivePush(updated.docUid);
        }
      }
    });

    ws.on("close", () => {
      if (client.authTimer) clearTimeout(client.authTimer);
      leaveCurrentRoom(client);
    });

    ws.on("error", () => {
      if (client.authTimer) clearTimeout(client.authTimer);
      leaveCurrentRoom(client);
    });
  });

  const close = () => {
    httpServer.off("upgrade", handleUpgrade);
    for (const timer of partnerPushTimers.values()) clearTimeout(timer);
    partnerPushTimers.clear();
    wss.close();
  };

  return { wss, broadcastRoomEvent, close };
}
