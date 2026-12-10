import type { RequestHandler } from "express";
import type multer from "multer";
import type Stripe from "stripe";

export interface ServerRouteContext {
  // Core storage & secrets
  getDb: () => any;
  saveDb: (data: any) => void;
  jwtSecret: string;
  dbFile: string;
  appDir: string;

  // External / infrastructure helpers
  getSafeSharp: () => Promise<any>;
  getStripe: () => Stripe | null;
  getEmailTransporter: () => any;
  resolveRequestOrigin: (req: any) => string;
  sendTransactionalEmail: (
    to: string,
    subject: string,
    html: string,
    text?: string,
    headers?: Record<string, string>,
    attachments?: any[]
  ) => Promise<{ success: boolean; simulated?: boolean; error?: string; messageId?: string }>;
  sendEmailViaSMTP: (
    to: string,
    subject: string,
    html: string,
    text?: string,
    headers?: Record<string, string>,
    attachments?: any[]
  ) => Promise<{ success: boolean; simulated?: boolean; error?: string; messageId?: string }>;
  execPromise: (command: string, options?: any) => Promise<{ stdout: string; stderr: string }>;

  // Uploads & static file sync
  upload: multer.Multer;
  privateDocumentUpload: multer.Multer;
  uploadDossierDocs: multer.Multer;
  uploadDossierThumbnail: multer.Multer;
  uploadResearchFile: multer.Multer;
  uploadChunkMulter: multer.Multer;
  syncFileAcrossUploadDirs: (relPathOrAbsPath: string) => void;
  mirrorUploadToDist: (subpath: string) => void;
  uploadsPath: string;
  distUploadsPath: string;
  staticUploadsOptions: any;
  dataproductSandboxCsp: string;

  // Auth & RBAC middlewares
  requireAuth: RequestHandler;
  requireAdmin: RequestHandler;
  requireTreasurerOrAdmin: RequestHandler;
  requireSecretaryOrAdmin: RequestHandler;
  requireChairmanOrAdmin: RequestHandler;
  requireBoardOrAdmin: RequestHandler;
  requireVolunteerOrAdmin: RequestHandler;
  requireKeyUserOrAdmin: RequestHandler;
  requireCouncilOrAdmin: RequestHandler;
  optionalAuth: RequestHandler;

  // Feature flag middlewares
  requirePodcastsEnabled: RequestHandler;
  requireNewsletterEnabled: RequestHandler;
  requireSsoEnabled: RequestHandler;
  requireCouncilAuditEnabled: RequestHandler;

  // Rate limiters
  realIpKeyGenerator: (req: any) => string;
  captchaChallengeLimiter: RequestHandler;
  belafspraakLimiter: RequestHandler;
  contactLimiter: RequestHandler;
  articleErrorLimiter: RequestHandler;
  loginLimiter: RequestHandler;
  forgotPasswordLimiter: RequestHandler;
  registerLimiter: RequestHandler;
  newsletterLimiter: RequestHandler;

  // Shared domain helpers
  computeMembershipDetails: (user: any) => any;
  getSafeUserWithMembership: (user: any) => any;
  getUnsubscribeToken: (email: string) => string;
  getActiveNewsletterRecipients: (db: any) => Array<{
    email: string;
    name: string;
    type: "member" | "external";
    id: string;
  }>;
  extractCity: (address?: string) => string;
  checkAndUpdateExpiredBelafspraken: (db: any) => boolean;
  getLastCacheClearedTime: () => string | null;
  setLastCacheClearedTime: (ts: string | null) => void;
  getLastSystemSyncTime: () => string | null;
  setLastSystemSyncTime: (ts: string | null) => void;
}
