import express from "express";
import type { ServerRouteContext } from "../serverContext.js";
import { createCouncilTopicsRouter } from "./council/councilTopicsRoutes.js";
import { createCouncilResearchToezeggingenRouter } from "./council/councilResearchToezeggingenRoutes.js";
import { createCouncilDocumentsProxyRouter } from "./council/councilDocumentsProxyRoutes.js";
import { createCouncilDossierManagementRouter } from "./council/councilDossierManagementRoutes.js";

/**
 * Composes the 4 modular council domain routers:
 * 1. Agenda topics, contributions, member feedback, notes, ZIP export & standpunt matching
 * 2. Written questions (Art. 41 RvO), toezeggingen & fractie research
 * 3. Hardened document proxy, metadata exports, catalog & user favorites
 * 4. Dossiers, subdossiers, missing-file repair, bulk uploads & classification
 */
export function createCouncilDossiersRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  router.use(createCouncilTopicsRouter(ctx));
  router.use(createCouncilResearchToezeggingenRouter(ctx));
  router.use(createCouncilDocumentsProxyRouter(ctx));
  router.use(createCouncilDossierManagementRouter(ctx));
  return router;
}
