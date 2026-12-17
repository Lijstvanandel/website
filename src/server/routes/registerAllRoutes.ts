import type express from "express";
import type { ServerRouteContext } from "../serverContext.js";
import { ensureBestuurDocumentPdf } from "../organizationDocService.js";
import { setSessionCookie, clearSessionCookie } from "../middleware/authMiddleware.js";
import {
  anonymizeBelafspraakInVault,
  bulkAnonymizeOldBelafsprakenInVault,
  saveVaultItem,
  deleteVaultItem,
} from "../sqliteDatabase.js";
import { getClientIp } from "../antiSpamService.js";
import { notifyRaadslidForBelafspraak } from "../pushService.js";
import { createDataproductRouter } from "./dataproductRoutes.js";
import { createTwoFactorRouter } from "./twoFactorRoutes.js";
import { createSsoRouter } from "./ssoRoutes.js";
import { createDonationRouter } from "./donationRoutes.js";
import { createAccountRouter } from "./accountRoutes.js";
import { createBelafspraakRouter } from "./belafspraakRoutes.js";
import { createDocumentRouter } from "./documentRoutes.js";
import { createAnalyticsRouter } from "./analyticsRoutes.js";
import { createMediaAssetsRouter } from "./mediaAssetsRoutes.js";
import { createAuthUsersRouter } from "./authUsersRoutes.js";
import { createBoardPortalRouter } from "./boardPortalRoutes.js";
import { createMembershipNewsletterPushRouter } from "./membershipNewsletterPushRoutes.js";
import { createPublicContentRouter } from "./publicContentRoutes.js";
import { createNewsMediaRouter } from "./newsMediaRoutes.js";
import { createEventsTicketsRouter } from "./eventsTicketsRoutes.js";
import { createSystemAdminRouter } from "./systemAdminRoutes.js";
import { createCouncilDossiersRouter } from "./councilDossiersRoutes.js";
import { createCouncilArchiveAuditRouter } from "./councilArchiveAuditRoutes.js";
import { createPartySettingsRouter } from "./partySettingsRoutes.js";
import { createNotubizClipsRouter } from "./notubizClipsRoutes.js";
import { createDeelpuntRouter } from "./deelpuntRoutes.js";
import { createMotieRadarRouter } from "./motieRadarRoutes.js";

/**
 * Mounts all 18 modular domain routers onto the Express application in deterministic
 * route-precedence order. Used both by server.ts in production/dev and by the automated
 * route-table security & IDOR regression test suite.
 */
export function registerAllDomainRoutes(
  app: express.Application,
  ctx: ServerRouteContext
): void {
  // 1. Confined dataproduct sandbox & PDF view routes
  app.use(
    createDataproductRouter({
      ensureBestuurDocumentPdf,
      optionalAuth: ctx.optionalAuth,
      getDb: ctx.getDb,
      getSafeUserWithMembership: ctx.getSafeUserWithMembership,
    })
  );

  // 2. Upload security guards, health/version, OG image optimizer, static uploads/assets & CAPTCHA config
  app.use(createMediaAssetsRouter(ctx));

  // 3. 2FA TOTP & recovery code routes
  app.use(
    createTwoFactorRouter({
      getDb: ctx.getDb,
      saveVaultItem,
      getSafeUserWithMembership: ctx.getSafeUserWithMembership,
      requireAuth: ctx.requireAuth,
      requireAdmin: ctx.requireAdmin,
      loginLimiter: ctx.loginLimiter,
      jwtSecret: ctx.jwtSecret,
      getClientIp,
      setSessionCookie,
    })
  );

  // 4. First-party OIDC / OAuth2 SSO provider routes (PKCE S256 enforced)
  app.use(
    createSsoRouter({
      getDb: ctx.getDb,
      getSafeUserWithMembership: ctx.getSafeUserWithMembership,
      requireSsoEnabled: ctx.requireSsoEnabled,
      requireAuth: ctx.requireAuth,
      requireAdmin: ctx.requireAdmin,
      loginLimiter: ctx.loginLimiter,
      jwtSecret: ctx.jwtSecret,
      clearSessionCookie,
    })
  );

  // 5. Donations (Stripe + AVG Art. 9 opt-in + anti-spam)
  app.use(
    createDonationRouter({
      getDb: ctx.getDb,
      saveDb: ctx.saveDb,
      getStripe: ctx.getStripe,
      resolveRequestOrigin: ctx.resolveRequestOrigin,
    })
  );

  // 6. Authenticated member account, profile, credentials & self-deletion
  app.use(
    createAccountRouter({
      getDb: ctx.getDb,
      saveDb: ctx.saveDb,
      saveVaultItem,
      deleteVaultItem,
      getSafeUserWithMembership: ctx.getSafeUserWithMembership,
      requireAuth: ctx.requireAuth,
      loginLimiter: ctx.loginLimiter,
      jwtSecret: ctx.jwtSecret,
      setSessionCookie,
      clearSessionCookie,
    })
  );

  // 7. Authentication, registration, password reset, portal approvals, admin user CRUD & login benefits
  app.use(createAuthUsersRouter(ctx));

  // 8. Board portal (Treasurer, Secretary, Chairman, Bestuur & Organization Documents)
  app.use(createBoardPortalRouter(ctx));

  // 9. Membership billing/checkout, Stripe webhook, Newsletter & Push notifications
  app.use(createMembershipNewsletterPushRouter(ctx));

  // 10. Public & admin content (Fractieleden, QR-locations, Stellingen/Polls, Contact, FAQs, Speerpunten, Wijken, Vacatures, Stemgedrag)
  app.use(createPublicContentRouter(ctx));

  // 11. News, Videos, Podcasts, External News & Categories
  app.use(createNewsMediaRouter(ctx));

  // 12. Events, QR-Tickets (HMAC-verified), Door Scanner & Partner Federation
  app.use(createEventsTicketsRouter(ctx));

  // 13. Belafspraken (callbacks, IDOR-protected status updates, AVG Art. 17 anonymization)
  app.use(
    createBelafspraakRouter({
      getDb: ctx.getDb,
      saveDb: ctx.saveDb,
      requireAuth: ctx.requireAuth,
      requireSecretaryOrAdmin: ctx.requireSecretaryOrAdmin,
      requireCouncilOrAdmin: ctx.requireCouncilOrAdmin,
      belafspraakLimiter: ctx.belafspraakLimiter,
      checkAndUpdateExpiredBelafspraken: ctx.checkAndUpdateExpiredBelafspraken,
      notifyRaadslidForBelafspraak,
      anonymizeBelafspraakInVault,
      bulkAnonymizeOldBelafsprakenInVault,
    })
  );

  // 14. Confidential member documents & legal documents
  app.use(
    createDocumentRouter({
      getDb: ctx.getDb,
      saveDb: ctx.saveDb,
      requireAuth: ctx.requireAuth,
      requireSecretaryOrAdmin: ctx.requireSecretaryOrAdmin,
      uploadSingleFile: ctx.privateDocumentUpload.single("document"),
      getSafeUserWithMembership: ctx.getSafeUserWithMembership,
    })
  );

  // 15. System administration, cache, backups, sitemap/robots, scraper health & background jobs
  app.use(createSystemAdminRouter(ctx));

  // 16. Council & fractie dossiers, member topics/feedback, toezeggingen, research & document catalog
  app.use(createCouncilDossiersRouter(ctx));

  // 17. Council full-text search, audit logs, Overijssel & Waterschap scrapers, admin council audit
  app.use(createCouncilArchiveAuditRouter(ctx));

  // 18. Visitor performance & AVG Art. 9 content analytics
  app.use(
    createAnalyticsRouter({
      getDb: ctx.getDb,
      requireAuth: ctx.requireAuth,
      requireAdmin: ctx.requireAdmin,
      getClientIp,
      realIpKeyGenerator: ctx.realIpKeyGenerator,
    })
  );

  // 19. Dynamic Multi-Party Settings, Encrypted Vault Credentials, Hoogeveen Map & NotuBiz Adapter
  app.use(createPartySettingsRouter(ctx));

  // 20. NotuBiz Speaker Contribution Clipper & Pending Video Inbox
  app.use(createNotubizClipsRouter(ctx));

  // 21. Deelpunt: Cross-Municipality SharePoint Document Library & Federation Sync
  app.use(createDeelpuntRouter(ctx));

  // 22. Motie-Radar: RaadKijker Open Data Streaming Sync & On-Demand Motion Cache
  app.use(createMotieRadarRouter(ctx));
}
