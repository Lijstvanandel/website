import express from "express";
import jwt from "jsonwebtoken";

export const SESSION_COOKIE_NAME = "osl_session";

export function parseCookieHeader(cookieHeader: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof cookieHeader !== "string" || !cookieHeader.trim()) return out;
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function isSecureRequestContext(req: any): boolean {
  if (process.env.NODE_ENV === "production") return true;
  if (req?.secure) return true;
  const forwardedProto = String(req?.headers?.["x-forwarded-proto"] || "").toLowerCase();
  return forwardedProto.split(",")[0]?.trim() === "https";
}

const PRIVILEGED_SESSION_ROLES = new Set([
  "admin",
  "superadmin",
  "voorzitter",
  "secretaris",
  "penningmeester",
  "bestuur",
  "key-user",
  "raadslid",
  "fractielid",
  "vrijwilliger",
]);

export function isPrivilegedSessionRole(role?: string | null): boolean {
  const normalized = String(role || "").toLowerCase().trim();
  return PRIVILEGED_SESSION_ROLES.has(normalized);
}

/**
 * Computes bounded session lifetimes:
 * - Board, council, volunteer & admin roles: maximum 24 hours
 * - Regular members: 30 days with rememberMe, 24 hours otherwise
 */
export function getSessionLifetimeForUser(
  user?: { role?: string | null } | null,
  rememberMe = true
): { expiresIn: "24h" | "30d"; maxAgeSeconds: number } {
  if (user && isPrivilegedSessionRole(user.role)) {
    return { expiresIn: "24h", maxAgeSeconds: 24 * 60 * 60 };
  }
  if (rememberMe) {
    return { expiresIn: "30d", maxAgeSeconds: 30 * 24 * 60 * 60 };
  }
  return { expiresIn: "24h", maxAgeSeconds: 24 * 60 * 60 };
}

/**
 * Signs a standard portal session JWT embedding `tv` (tokenVersion) for instant
 * session revocation upon password change, 2FA change, role change, or account deactivation.
 */
export function signSessionToken(
  user: { id: string | number; username: string; role?: string | null; tokenVersion?: number },
  jwtSecret: string,
  rememberMe = true
): string {
  const { expiresIn } = getSessionLifetimeForUser(user, rememberMe);
  const tv = Number(user.tokenVersion || 1);
  return jwt.sign(
    { id: user.id, username: user.username, tv },
    jwtSecret,
    { algorithm: "HS256", expiresIn }
  );
}

/**
 * Sets an HttpOnly, SameSite=Strict session cookie (with Secure on HTTPS/production).
 * MUST ONLY be called after full authentication (and after 2FA verification when enabled).
 */
export function setSessionCookie(
  res: any,
  req: any,
  token: string,
  rememberMe = true,
  user?: { role?: string | null } | null
): void {
  const { maxAgeSeconds } = getSessionLifetimeForUser(user, rememberMe);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isSecureRequestContext(req)) {
    parts.push("Secure");
  }
  res.append("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(res: any, req: any): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (isSecureRequestContext(req)) {
    parts.push("Secure");
  }
  res.append("Set-Cookie", parts.join("; "));
}

export interface AuthMiddlewareDeps {
  getDb: () => any;
  jwtSecret: string;
}

export interface AuthMiddlewareBundle {
  requireAuth: express.RequestHandler;
  requireAdmin: express.RequestHandler;
  requireTreasurerOrAdmin: express.RequestHandler;
  requireSecretaryOrAdmin: express.RequestHandler;
  requireChairmanOrAdmin: express.RequestHandler;
  requireBoardOrAdmin: express.RequestHandler;
  requireVolunteerOrAdmin: express.RequestHandler;
  requireKeyUserOrAdmin: express.RequestHandler;
  requireCouncilOrAdmin: express.RequestHandler;
  optionalAuth: express.RequestHandler;
}

/**
 * Centralized Authentication & Role-Based Access Control (RBAC) middleware bundle.
 * All protected routes share these single-source-of-truth checks so JWT algorithm pinning,
 * pre-auth 2FA challenge rejection, account active status, tokenVersion revocation,
 * and role verification cannot drift across modules.
 */
export function createAuthMiddleware(deps: AuthMiddlewareDeps): AuthMiddlewareBundle {
  const { getDb, jwtSecret } = deps;

  // Strictly extract tokens from Authorization Bearer header or HttpOnly session cookie only
  // (never from req.query.token, preventing session JWT leakage in server logs, history, or Referer headers).
  const extractToken = (req: any): string | undefined => {
    const authHeader = req.headers?.authorization;
    let token: string | undefined;

    if (typeof authHeader === "string" && authHeader.toLowerCase().startsWith("bearer ")) {
      token = authHeader.slice(7).trim();
    } else {
      const cookies = parseCookieHeader(req.headers?.cookie);
      if (cookies[SESSION_COOKIE_NAME]) {
        token = cookies[SESSION_COOKIE_NAME].trim();
      }
    }

    if (!token) return undefined;
    if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
      token = token.slice(1, -1).trim();
    }
    if (!token || token === "null" || token === "undefined") {
      return undefined;
    }
    return token;
  };

  const requireAuth: express.RequestHandler = (req: any, res: any, next: any) => {
    const token = extractToken(req);
    if (!token) {
      return res.status(401).json({
        error: "Niet geautoriseerd: geen sessietoken gevonden. Log alstublieft opnieuw in.",
        code: "NO_TOKEN",
      });
    }

    try {
      const decoded: any = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });

      if (decoded?.purpose === "2fa_challenge") {
        return res.status(401).json({
          error: "Tweestapsverificatie nog niet afgerond. Voer eerst uw authenticatiecode in.",
          code: "TWO_FACTOR_REQUIRED",
        });
      }

      if (decoded?.purpose && decoded.purpose !== "session") {
        return res.status(401).json({
          error: "Dit beperkte token kan niet worden gebruikt voor algemene API-toegang.",
          code: "INVALID_TOKEN_PURPOSE",
        });
      }

      const db = getDb();
      const user =
        decoded?.id !== undefined && decoded?.id !== null && String(decoded.id).trim() !== ""
          ? (db.users || []).find((u: any) => String(u.id) === String(decoded.id))
          : null;
      if (!user || user.isActive === false) {
        return res.status(401).json({
          error: "Account is gedeactiveerd of sessie ongeldig. Log opnieuw in.",
          code: "USER_INACTIVE",
        });
      }

      const currentTokenVersion = Number(user.tokenVersion || 1);
      const tokenVersion = Number(decoded.tv || 1);
      if (tokenVersion !== currentTokenVersion) {
        return res.status(401).json({
          error: "Uw sessie is beëindigd na een beveiligingswijziging. Log opnieuw in.",
          code: "SESSION_REVOKED",
        });
      }

      req.user = user;
      next();
    } catch (error: any) {
      const isExpired = error?.name === "TokenExpiredError";
      return res.status(401).json({
        error: isExpired
          ? "Uw inlogsessie is verlopen. Log alstublieft even opnieuw in via het menu."
          : "Uw inlogsessie is niet meer geldig of vernieuwd. Log alstublieft even opnieuw in via het menu.",
        code: isExpired ? "TOKEN_EXPIRED" : "INVALID_TOKEN",
      });
    }
  };

  const requireAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    const role = String(req.user?.role || "").toLowerCase().trim();
    if (
      role !== "admin" &&
      role !== "superadmin" &&
      role !== "voorzitter" &&
      role !== "secretaris" &&
      role !== "bestuur" &&
      role !== "key-user"
    ) {
      return res.status(403).json({ error: "Toegang geweigerd: beheerdersrechten vereist" });
    }
    next();
  };

  const requireTreasurerOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    if (req.user?.role !== "admin" && req.user?.role !== "penningmeester") {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of penningmeestersrechten vereist" });
    }
    next();
  };

  const requireSecretaryOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    if (req.user?.role !== "admin" && req.user?.role !== "secretaris") {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of secretarisrechten vereist" });
    }
    next();
  };

  const requireChairmanOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    if (req.user?.role !== "admin" && req.user?.role !== "voorzitter") {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of voorzittersrechten vereist" });
    }
    next();
  };

  const requireBoardOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    const role = req.user?.role;
    if (
      role !== "admin" &&
      role !== "key-user" &&
      role !== "voorzitter" &&
      role !== "secretaris" &&
      role !== "penningmeester" &&
      role !== "bestuur"
    ) {
      return res.status(403).json({ error: "Toegang geweigerd: bestuurs-, beheerders- of key-userrechten vereist" });
    }
    next();
  };

  const requireVolunteerOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    if (req.user?.role !== "admin" && req.user?.role !== "vrijwilliger") {
      return res.status(403).json({ error: "Toegang geweigerd: beheerders- of vrijwilligersrechten vereist" });
    }
    next();
  };

  const requireKeyUserOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    const role = req.user?.role;
    if (role !== "admin" && role !== "key-user" && role !== "voorzitter") {
      return res.status(403).json({ error: "Toegang geweigerd: beheerder- of key-userrechten vereist" });
    }
    next();
  };

  const requireCouncilOrAdmin: express.RequestHandler = (req: any, res: any, next: any) => {
    const role = req.user?.role;
    if (
      role !== "admin" &&
      role !== "key-user" &&
      role !== "raadslid" &&
      role !== "fractielid" &&
      role !== "voorzitter" &&
      role !== "bestuur" &&
      role !== "secretaris" &&
      role !== "penningmeester"
    ) {
      return res.status(403).json({
        error: "Toegang geweigerd: alleen toegankelijk voor raadsleden, fractieleden of het bestuur.",
      });
    }
    next();
  };

  const optionalAuth: express.RequestHandler = (req: any, _res: any, next: any) => {
    const token = extractToken(req);
    if (!token) {
      req.user = null;
      return next();
    }
    try {
      const decoded: any = jwt.verify(token, jwtSecret, { algorithms: ["HS256"] });
      if (decoded?.purpose === "2fa_challenge" || (decoded?.purpose && decoded.purpose !== "session")) {
        req.user = null;
        return next();
      }
      const db = getDb();
      const user =
        decoded?.id !== undefined && decoded?.id !== null && String(decoded.id).trim() !== ""
          ? (db.users || []).find((u: any) => String(u.id) === String(decoded.id))
          : null;
      if (!user || user.isActive === false) {
        req.user = null;
        return next();
      }
      const currentTokenVersion = Number(user.tokenVersion || 1);
      const tokenVersion = Number(decoded.tv || 1);
      if (tokenVersion !== currentTokenVersion) {
        req.user = null;
        return next();
      }
      req.user = user;
    } catch {
      req.user = null;
    }
    next();
  };

  return {
    requireAuth,
    requireAdmin,
    requireTreasurerOrAdmin,
    requireSecretaryOrAdmin,
    requireChairmanOrAdmin,
    requireBoardOrAdmin,
    requireVolunteerOrAdmin,
    requireKeyUserOrAdmin,
    requireCouncilOrAdmin,
    optionalAuth,
  };
}
