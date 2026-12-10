import express from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { getClientIp } from "../antiSpamService.js";
import {
  getJwksResponse,
  getIssuerBaseUrl,
  isAllowedRedirectUri,
  isAllowedSsoOrigin,
  isValidPkceS256Challenge,
  resolveSsoClientInfo,
  createAuthorizationCode,
  consumeAuthorizationCode,
  issueTokensForUser,
  verifyRefreshToken,
  revokeRefreshToken,
  verifySsoOrPortalAccessToken,
  recordSsoTelemetryEvent,
  getSsoAnalyticsSummary,
  resetSsoAnalytics,
  type SsoActorStatus,
  type SsoTelemetryEventType,
} from "../ssoService.js";

export interface SsoRouterDeps {
  getDb: () => any;
  getSafeUserWithMembership: (user: any) => any;
  requireSsoEnabled: express.RequestHandler;
  requireAuth: express.RequestHandler;
  requireAdmin: express.RequestHandler;
  loginLimiter: express.RequestHandler;
  jwtSecret: string;
  clearSessionCookie: (res: any, req: any) => void;
}

/**
 * Modular Express Router for the central OSL SSO / OpenID Connect Identity Provider API.
 * Enforces exact origin & exact redirect_uri matching (no wildcards), single-use authorization
 * codes with PKCE support, RS256 token issuance, and centralized auth/admin middleware.
 */
export function createSsoRouter(deps: SsoRouterDeps): express.Router {
  const {
    getDb,
    getSafeUserWithMembership,
    requireSsoEnabled,
    requireAuth,
    requireAdmin,
    loginLimiter,
    jwtSecret,
    clearSessionCookie,
  } = deps;

  const router = express.Router();

  const ssoTelemetryLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel telemetrieverzoeken vanaf dit IP-adres.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const ssoVerifyLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: "Te veel token-verificatieverzoeken vanaf dit IP-adres.",
      code: "RATE_LIMIT_EXCEEDED",
    },
  });

  const applySsoCors = (req: any, res: any, allowWildcard = false) => {
    const reqOrigin = req.headers.origin;
    if (reqOrigin && isAllowedSsoOrigin(reqOrigin)) {
      res.setHeader("Access-Control-Allow-Origin", reqOrigin);
      res.setHeader("Vary", "Origin");
    } else if (allowWildcard) {
      res.setHeader("Access-Control-Allow-Origin", "*");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-OSL-Action, X-OSL-Client");
  };

  router.options(
    ["/.well-known/jwks.json", "/.well-known/openid-configuration"],
    (req: any, res: any) => {
      applySsoCors(req, res, true);
      return res.status(204).end();
    }
  );

  router.options(
    [
      "/api/auth/token",
      "/api/auth/verify",
      "/api/auth/userinfo",
      "/api/auth/logout",
      "/api/sso/telemetry",
    ],
    (req: any, res: any) => {
      applySsoCors(req, res, false);
      return res.status(204).end();
    }
  );

  // Publieke RS256 sleutel voor offline JWT-verificatie door gekoppelde dashboards
  router.get("/.well-known/jwks.json", requireSsoEnabled, (req: any, res: any) => {
    applySsoCors(req, res, true);
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    return res.json(getJwksResponse());
  });

  // OpenID Connect Discovery metadata
  router.get("/.well-known/openid-configuration", requireSsoEnabled, (req: any, res: any) => {
    applySsoCors(req, res, true);
    const iss = getIssuerBaseUrl();
    return res.json({
      issuer: iss,
      authorization_endpoint: `${iss}/authorize`,
      token_endpoint: `${iss}/api/auth/token`,
      userinfo_endpoint: `${iss}/api/auth/userinfo`,
      jwks_uri: `${iss}/.well-known/jwks.json`,
      end_session_endpoint: `${iss}/sso/logout`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: ["openid", "profile", "email", "export:csv", "export:json"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    });
  });

  // Valideer client_id & redirect_uri voor het /authorize scherm (en /sso/logout)
  router.get("/api/sso/client-info", requireSsoEnabled, (req: any, res: any) => {
    const clientId = typeof req.query.client_id === "string" ? req.query.client_id : "";
    const redirectUri = typeof req.query.redirect_uri === "string" ? req.query.redirect_uri : "";
    const allowed = isAllowedRedirectUri(redirectUri);
    const info = resolveSsoClientInfo(clientId, redirectUri);
    if (!allowed) {
      return res.status(400).json({
        allowed: false,
        ...info,
        error: "Ongeldige of niet-toegestane redirect_uri voor OSL SSO.",
      });
    }
    return res.json({
      allowed: true,
      ...info,
    });
  });

  // Geef een eenmalige autorisatiecode (+ optionele PKCE challenge) af voor de ingelogde gebruiker
  router.post("/api/sso/authorize", requireSsoEnabled, requireAuth, (req: any, res: any) => {
    const {
      client_id,
      redirect_uri,
      state,
      code_challenge,
      code_challenge_method,
      scope,
      nonce,
    } = req.body || {};

    if (!redirect_uri || typeof redirect_uri !== "string" || !isAllowedRedirectUri(redirect_uri)) {
      return res.status(400).json({ error: "Ongeldige of niet-toegestane redirect_uri." });
    }

    const normalizedPkceMethod = String(code_challenge_method || "S256").trim().toUpperCase();
    if (normalizedPkceMethod !== "S256" || !isValidPkceS256Challenge(code_challenge)) {
      return res.status(400).json({
        error: "PKCE met code_challenge_method=S256 en een geldige code_challenge is verplicht voor OSL SSO.",
      });
    }

    const user = req.user;
    if (!user || user.isActive === false) {
      return res.status(403).json({ error: "Account is gedeactiveerd." });
    }
    const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
    if (user.portalApproved === false && !isPrivileged) {
      return res.status(403).json({ error: "Account wacht nog op goedkeuring van een beheerder." });
    }

    const effectiveClientId = String(client_id || "osl-dataproduct").trim() || "osl-dataproduct";
    const code = createAuthorizationCode({
      userId: String(user.id),
      clientId: effectiveClientId,
      redirectUri: redirect_uri,
      codeChallenge: String(code_challenge).trim(),
      codeChallengeMethod: "S256",
      scope: typeof scope === "string" ? scope : undefined,
      nonce: typeof nonce === "string" ? nonce : undefined,
    });

    const targetUrl = new URL(redirect_uri);
    targetUrl.searchParams.set("code", code);
    if (typeof state === "string" && state.length > 0) {
      targetUrl.searchParams.set("state", state);
    }
    targetUrl.searchParams.set("iss", getIssuerBaseUrl());

    return res.json({
      code,
      state: state || "",
      redirectTo: targetUrl.toString(),
    });
  });

  // Wissel autorisatiecode (+ code_verifier) of refresh_token om voor RS256 JWT access_token
  router.post(
    "/api/auth/token",
    requireSsoEnabled,
    express.urlencoded({ extended: false }),
    loginLimiter,
    (req: any, res: any) => {
      applySsoCors(req, res, false);
      const body = req.body || {};
      const grantType = String(body.grant_type || (body.refresh_token ? "refresh_token" : "authorization_code"));
      const db = getDb();

      if (grantType === "refresh_token") {
        const refreshToken = body.refresh_token;
        if (!refreshToken || typeof refreshToken !== "string") {
          return res.status(400).json({ error: "invalid_request", error_description: "refresh_token ontbreekt." });
        }
        const verified = verifyRefreshToken(refreshToken);
        if (!verified.ok) {
          return res.status(401).json({ error: "invalid_grant", error_description: verified.error });
        }
        const user = db.users.find((u: any) => String(u.id) === String(verified.payload.sub));
        if (!user || user.isActive === false) {
          return res.status(401).json({
            error: "invalid_grant",
            error_description: "Gebruiker niet gevonden of account gedeactiveerd.",
          });
        }
        if (Number(verified.payload?.tv || 1) !== Number(user.tokenVersion || 1)) {
          return res.status(401).json({
            error: "invalid_grant",
            error_description: "Sessie is beëindigd na een beveiligingswijziging.",
          });
        }
        const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
        if (user.portalApproved === false && !isPrivileged) {
          return res.status(403).json({
            error: "access_denied",
            error_description: "Account wacht nog op goedkeuring.",
          });
        }
        const tokenClientId = String(verified.payload.client_id || "osl-dataproduct");
        if (body.client_id && String(body.client_id).trim() !== tokenClientId) {
          return res.status(400).json({
            error: "invalid_client",
            error_description: "client_id komt niet overeen met het refresh token.",
          });
        }

        // Rotate refresh token: revoke the consumed token immediately before issuing the replacement pair
        revokeRefreshToken(refreshToken);

        const safeUser = getSafeUserWithMembership(user);
        const tokens = issueTokensForUser({
          user,
          safeUser,
          clientId: tokenClientId,
          scope: verified.payload.scope,
        });
        return res.json(tokens);
      }

      if (grantType !== "authorization_code") {
        return res.status(400).json({
          error: "unsupported_grant_type",
          error_description: "Ondersteunde grant_types zijn authorization_code en refresh_token.",
        });
      }

      const code = body.code;
      if (!code || typeof code !== "string") {
        return res.status(400).json({ error: "invalid_request", error_description: "Autorisatiecode ontbreekt." });
      }

      const consumed = consumeAuthorizationCode({
        code,
        redirectUri: typeof body.redirect_uri === "string" ? body.redirect_uri : undefined,
        clientId: typeof body.client_id === "string" ? body.client_id : undefined,
        codeVerifier: typeof body.code_verifier === "string" ? body.code_verifier : undefined,
      });

      if (!consumed.ok) {
        return res.status(consumed.status).json({
          error: "invalid_grant",
          error_description: consumed.error,
        });
      }

      const user = db.users.find((u: any) => String(u.id) === String(consumed.entry.userId));
      if (!user || user.isActive === false) {
        return res.status(401).json({
          error: "invalid_grant",
          error_description: "Gebruiker niet gevonden of account gedeactiveerd.",
        });
      }
      const isPrivileged = user.role === "admin" || user.role === "key-user" || user.role === "voorzitter";
      if (user.portalApproved === false && !isPrivileged) {
        return res.status(403).json({
          error: "access_denied",
          error_description: "Account wacht nog op goedkeuring.",
        });
      }

      const safeUser = getSafeUserWithMembership(user);
      const tokens = issueTokensForUser({
        user,
        safeUser,
        clientId: consumed.entry.clientId,
        scope: consumed.entry.scope,
        nonce: consumed.entry.nonce,
      });

      recordSsoTelemetryEvent({
        clientId: consumed.entry.clientId,
        redirectUri: consumed.entry.redirectUri,
        eventType: "sso_login_completed",
        actorStatus: tokens.user.is_member ? "member" : "non_member",
        scope: consumed.entry.scope,
        note: "SSO autorisatiecode omgewisseld",
      });

      return res.json(tokens);
    }
  );

  // Publiek CORS & sendBeacon telemetry-endpoint voor gekoppelde dataproducten
  // Vereist een geverifieerde Origin- of Referer-header van een toegestaan OSL-dashboard
  router.post(
    "/api/sso/telemetry",
    requireSsoEnabled,
    express.text({ type: "text/plain", limit: "32kb" }),
    ssoTelemetryLimiter,
    (req: any, res: any) => {
      applySsoCors(req, res, false);
      let body: Record<string, any> = {};
      if (typeof req.body === "string") {
        try {
          body = JSON.parse(req.body);
        } catch {
          return res.status(400).json({ error: "Ongeldige JSON payload." });
        }
      } else if (req.body && typeof req.body === "object") {
        body = req.body;
      }

      const clientId = String(body.client_id || body.clientId || "").trim();
      const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : undefined;

      // Strictly read HTTP Origin / Referer headers first (never trust body.origin over HTTP headers)
      const headerOrigin =
        (typeof req.headers.origin === "string" && req.headers.origin.trim()) ||
        (typeof req.headers.referer === "string" && req.headers.referer.trim()) ||
        "";

      const authHeader = String(req.headers.authorization || "");
      const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const candidateToken = bearerToken || (typeof body.access_token === "string" ? body.access_token.trim() : "");

      let verifiedTokenResult: ReturnType<typeof verifySsoOrPortalAccessToken> | null = null;
      if (candidateToken) {
        const db = getDb();
        verifiedTokenResult = verifySsoOrPortalAccessToken(
          candidateToken,
          jwtSecret,
          db.users || [],
          getSafeUserWithMembership
        );
      }

      // Reject unauthenticated telemetry unless the browser Origin/Referer matches an explicitly allowlisted dashboard
      const hasTrustedHeaderOrigin = Boolean(headerOrigin && isAllowedSsoOrigin(headerOrigin));
      const hasValidAuthToken = Boolean(verifiedTokenResult && verifiedTokenResult.valid);
      if (!hasTrustedHeaderOrigin && !hasValidAuthToken) {
        return res.status(403).json({
          error: "Herkomst is niet toegestaan voor OSL SSO-telemetrie.",
        });
      }

      let actorStatus: SsoActorStatus = "anonymous";
      if (verifiedTokenResult && verifiedTokenResult.valid) {
        actorStatus = verifiedTokenResult.claims.is_member ? "member" : "non_member";
      }

      const rawEventType = String(body.event_type || body.eventType || "export_attempt").toLowerCase();
      const eventType: SsoTelemetryEventType =
        rawEventType === "sso_prompt_opened"
          ? "sso_prompt_opened"
          : rawEventType === "token_verified"
          ? "token_verified"
          : "export_attempt";

      const format = typeof body.format === "string" ? body.format : undefined;
      const scope = typeof body.scope === "string" ? body.scope : undefined;
      const note = typeof body.note === "string" ? body.note : body.exported === false ? "Export geblokkeerd (inlog vereist)" : undefined;

      recordSsoTelemetryEvent({
        clientId: clientId || "osl-dataproduct",
        redirectUri: redirectUri && isAllowedRedirectUri(redirectUri) ? redirectUri : undefined,
        origin: hasTrustedHeaderOrigin ? headerOrigin : undefined,
        eventType,
        actorStatus,
        format,
        scope,
        note,
      });

      return res.status(202).json({
        recorded: true,
        client_id: clientId || "osl-dataproduct",
        actor_status: actorStatus,
        event_type: eventType,
      });
    }
  );

  // Interne registratie vanuit /authorize zodat ook geannuleerde SSO-aanvragen vanuit dashboards zichtbaar zijn
  router.post("/api/sso/prompt-opened", requireSsoEnabled, ssoTelemetryLimiter, (req: any, res: any) => {
    const body = req.body || {};
    const clientId = String(body.client_id || "osl-dataproduct").trim();
    const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : undefined;
    if (!redirectUri || !isAllowedRedirectUri(redirectUri)) {
      return res.status(400).json({ error: "Ongeldige redirect_uri." });
    }

    const authHeader = String(req.headers.authorization || "");
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    let actorStatus: SsoActorStatus = "anonymous";

    if (bearerToken) {
      const db = getDb();
      const verified = verifySsoOrPortalAccessToken(
        bearerToken,
        jwtSecret,
        db.users || [],
        getSafeUserWithMembership
      );
      if (verified.valid) {
        actorStatus = verified.claims.is_member ? "member" : "non_member";
      }
    }

    const scope = typeof body.scope === "string" ? body.scope : undefined;
    const format = typeof body.format === "string" ? body.format : undefined;
    const action = typeof body.action === "string" ? body.action.trim().toLowerCase() : "";

    recordSsoTelemetryEvent({
      clientId,
      redirectUri,
      eventType: "sso_prompt_opened",
      actorStatus,
      format,
      scope,
      note: action === "export" ? "SSO geopend via exportknop" : "SSO inlogscherm geopend",
    });

    if (action === "export" || action.startsWith("export")) {
      recordSsoTelemetryEvent({
        clientId,
        redirectUri,
        eventType: "export_attempt",
        actorStatus,
        format,
        scope,
        note: actorStatus === "anonymous" ? "Export aangeklikt (niet ingelogd -> naar SSO)" : "Export aangeklikt via SSO",
      });
    }

    return res.status(202).json({ recorded: true, actor_status: actorStatus });
  });

  const handleSsoVerify = (req: any, res: any) => {
    applySsoCors(req, res, false);
    const authHeader = String(req.headers.authorization || "");
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const token = bearerToken || (typeof req.body?.token === "string" ? req.body.token.trim() : "");

    const clientId = String(
      req.query?.client_id || req.body?.client_id || req.headers["x-osl-client"] || ""
    ).trim();
    const action = String(
      req.query?.action || req.body?.action || req.headers["x-osl-action"] || ""
    )
      .trim()
      .toLowerCase();
    const format =
      (typeof req.query?.format === "string" && req.query.format) ||
      (typeof req.body?.format === "string" && req.body.format) ||
      undefined;
    const originHeader =
      (typeof req.headers.origin === "string" && req.headers.origin) ||
      (typeof req.headers.referer === "string" && req.headers.referer) ||
      undefined;

    if (!token) {
      if (action === "export" && clientId) {
        recordSsoTelemetryEvent({
          clientId,
          origin: originHeader,
          eventType: "export_attempt",
          actorStatus: "anonymous",
          format,
          userLabel: "Anonieme bezoeker",
          note: "Export geblokkeerd bij backend-check (geen token)",
        });
      }
      return res.status(401).json({
        active: false,
        valid: false,
        error: "Geen Bearer token meegegeven.",
      });
    }

    const db = getDb();
    const result = verifySsoOrPortalAccessToken(token, jwtSecret, db.users || [], getSafeUserWithMembership);
    if (!result.valid) {
      if (action === "export" && clientId) {
        recordSsoTelemetryEvent({
          clientId,
          origin: originHeader,
          eventType: "export_attempt",
          actorStatus: "anonymous",
          format,
          userLabel: "Anonieme bezoeker (ongeldig token)",
          note: "Export geweigerd bij token-verificatie",
        });
      }
      return res.status(401).json({
        active: false,
        valid: false,
        error: result.error,
      });
    }

    const effectiveClientId = clientId || (typeof result.claims?.aud === "string" ? result.claims.aud : "");
    if (action === "export") {
      recordSsoTelemetryEvent({
        clientId: effectiveClientId || "osl-dataproduct",
        origin: originHeader,
        eventType: "export_attempt",
        actorStatus: result.claims.is_member ? "member" : "non_member",
        format,
        note: "Export geverifieerd via /api/auth/verify",
      });
    } else if (clientId) {
      recordSsoTelemetryEvent({
        clientId,
        origin: originHeader,
        eventType: "token_verified",
        actorStatus: result.claims.is_member ? "member" : "non_member",
        format,
      });
    }

    return res.json({
      active: true,
      valid: true,
      ...result.claims,
      user: result.user,
    });
  };

  // Live verificatie en gebruikersinfo voor gekoppelde dashboard-backends of SPAs (rate-limited)
  router.get("/api/auth/verify", requireSsoEnabled, ssoVerifyLimiter, handleSsoVerify);
  router.post("/api/auth/verify", requireSsoEnabled, ssoVerifyLimiter, handleSsoVerify);

  router.get("/api/auth/userinfo", requireSsoEnabled, ssoVerifyLimiter, (req: any, res: any) => {
    applySsoCors(req, res, false);
    const authHeader = String(req.headers.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      return res.status(401).json({ error: "Geen Bearer token meegegeven." });
    }
    const db = getDb();
    const result = verifySsoOrPortalAccessToken(token, jwtSecret, db.users || [], getSafeUserWithMembership);
    if (!result.valid) {
      return res.status(401).json({ error: result.error });
    }
    return res.json(result.claims);
  });

  router.post("/api/auth/logout", requireSsoEnabled, (req: any, res: any) => {
    applySsoCors(req, res, false);
    clearSessionCookie(res, req);
    const refreshToken = req.body?.refresh_token;
    const revoked = revokeRefreshToken(typeof refreshToken === "string" ? refreshToken : null);
    return res.json({ success: true, revoked });
  });

  // Admin SSO & Dataproduct Export Analytics
  router.get("/api/admin/sso/analytics", requireSsoEnabled, requireAuth, requireAdmin, (_req: any, res: any) => {
    return res.json(getSsoAnalyticsSummary());
  });

  router.post("/api/admin/sso/analytics/reset", requireSsoEnabled, requireAuth, requireAdmin, (_req: any, res: any) => {
    return res.json(resetSsoAnalytics());
  });

  return router;
}
