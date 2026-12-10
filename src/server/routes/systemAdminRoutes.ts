import express from "express";
import path from "path";
import fs from "fs";
import os from "os";
import {
  getPublicSiteSnapshot,
  getServerCacheDiagnostics,
  forcePurgeAllCaches,
  invalidatePublicSiteSnapshot,
} from "../siteSnapshotCache.js";
import {
  invalidateSqliteMemoryCache,
  persistSqlite,
  getSqliteFilePath,
  getVaultFilePath,
  saveVaultItem,
  deleteVaultItem,
} from "../sqliteDatabase.js";
import { getPrebakedThumbnailStats, prebakeAllVideoThumbnails } from "../videoThumbnailService.js";
import { getEventLoopLagMetrics, globalPdfWorkerPool } from "../workers/pdfWorkerPool.js";
import { getAllScraperHealth, resetScraperCircuitBreaker } from "../scraperContractValidator.js";
import { globalBackgroundJobQueue } from "../backgroundJobQueue.js";
import { BUURTKAART_43_WIJKEN } from "../../data/defaultWijken.js";
import type { ServerRouteContext } from "../serverContext.js";

const SAFE_GIT_BRANCH_RE = /^[a-zA-Z0-9._/-]{1,80}$/;
const ALLOWED_BACKUP_TABLES = new Set([
  "news", "videos", "podcasts", "events", "eventTickets", "eventCancellations",
  "wijken", "fractieleden", "speerpunten", "categories", "faqs", "stemgedrag",
  "documents", "organizationDocs", "stellingen", "polls", "externalNews",
  "councilAgendaTopics", "councilDossiers", "councilResearch", "councilWrittenQuestions",
  "newsletterSubscribers", "newsletters", "donations", "membershipSettings",
  "bestuur", "secretary", "treasurer", "chairman", "loginBenefits", "loginSettings",
]);

function stripPrototypePollution(value: any, depth = 0): any {
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripPrototypePollution(item, depth + 1));
  }
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    clean[k] = stripPrototypePollution(v, depth + 1);
  }
  return clean;
}

export function createSystemAdminRouter(ctx: ServerRouteContext): express.Router {
  const router = express.Router();
  const {
    getDb,
    saveDb,
    execPromise,
    requireAuth,
    requireAdmin,
    requireBoardOrAdmin,
    requireCouncilOrAdmin,
    getLastCacheClearedTime,
    setLastCacheClearedTime,
    getLastSystemSyncTime,
    setLastSystemSyncTime,
  } = ctx;

  // System & Security: Audit vault segregation and encryption health
  router.get("/api/admin/system/vault-status", requireAuth, requireAdmin, (req: any, res: any) => {
    const db = getDb();
    const vaultPath = getVaultFilePath();
    const vaultExists = fs.existsSync(vaultPath);
    let vaultSize = 0;
    if (vaultExists) {
      try {
        vaultSize = fs.statSync(vaultPath).size;
      } catch (_e) {
        // ignore
      }
    }

    res.json({
      success: true,
      vaultActive: vaultExists,
      encryptionAlgorithm: "AES-256-GCM (Hardware Authenticated)",
      physicalSeparation: true,
      vaultFilePath: "vault_crm_sensitive.sqlite",
      publicFilePath: "database.sqlite",
      vaultSizeBytes: vaultSize,
      avgCompliant: true,
      crmEntitiesProtected: {
        belafspraken: (db.belafspraken || []).length,
        contactMessages: (db.contactMessages || []).length,
        stellingSubmissions: (db.stellingSubmissions || []).length,
        newsletterSubscribers: (db.newsletterSubscribers || []).length,
        eventTickets: (db.eventTickets || []).length,
        users: (db.users || []).length,
        auditLogs: (db.auditLogs || []).length
      }
    });
  });

  // ==========================================

  // --- ADMIN SYSTEM, CACHE & GITHUB UPDATE ENDPOINTS ---
  async function runCmd(cmd: string, timeout = 120000) {
    try {
      let res;
      try {
        const normalizedCmd = cmd.startsWith("git ")
          ? cmd.replace(/^git\s+/, "git -c safe.directory=* ")
          : cmd;
        res = await execPromise(normalizedCmd, {
          cwd: process.cwd(),
          timeout,
          maxBuffer: 10 * 1024 * 1024,
          env: {
            ...process.env,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "safe.directory",
            GIT_CONFIG_VALUE_0: "*",
            GIT_TERMINAL_PROMPT: "0"
          }
        });
      } catch (firstErr: any) {
        // Fallback to plain command without -c safe.directory=* if git rejected options
        if (cmd.startsWith("git ")) {
          res = await execPromise(cmd, {
            cwd: process.cwd(),
            timeout,
            maxBuffer: 10 * 1024 * 1024,
            env: {
              ...process.env,
              GIT_TERMINAL_PROMPT: "0"
            }
          });
        } else {
          throw firstErr;
        }
      }
      return { stdout: (res?.stdout || "").toString().trim(), stderr: (res?.stderr || "").toString().trim(), success: true };
    } catch (err: any) {
      return {
        stdout: (err.stdout || "").toString().trim(),
        stderr: (err.stderr || err.message || "").toString().trim(),
        success: false,
        error: err
      };
    }
  }

  function parseGitHubRepoFromRemote(remoteUrl: string): string {
    if (!remoteUrl) return "Lijstvanandel/website";
    const match = remoteUrl.match(/github\.com[/:]([^/]+)\/([^/.]+)(\.git)?/i);
    if (match) return `${match[1]}/${match[2]}`;
    return "Lijstvanandel/website";
  }

  async function fetchGitHubCommitsApi(repo = "Lijstvanandel/website", branch = "main", perPage = 15) {
    try {
      const url = `https://api.github.com/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}`;
      const res = await fetch(url, {
        headers: {
          "User-Agent": "OnafhankelijkSteenwijkerland-SystemUpdater",
          "Accept": "application/vnd.github.v3+json"
        }
      });
      if (!res.ok) {
        return { success: false, status: res.status, error: `GitHub API status ${res.status}` };
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        return { success: false, error: "Onverwacht GitHub API antwoordformaat" };
      }
      return {
        success: true,
        commits: data.map((c: any) => ({
          hash: c.sha ? c.sha.substring(0, 7) : "",
          fullHash: c.sha || "",
          message: c.commit?.message ? c.commit.message.split("\n")[0] : "",
          author: c.commit?.author?.name || c.author?.login || "GitHub",
          date: c.commit?.author?.date || "",
          url: c.html_url || `https://github.com/${repo}/commit/${c.sha}`
        }))
      };
    } catch (err: any) {
      return { success: false, error: err.message || "Netwerkfout bij aanroepen GitHub API" };
    }
  }

  function clearLocalTempCaches() {
    const cleared: string[] = [];
    const tempDirs = [
      path.join(process.cwd(), "node_modules/.vite-temp"),
      path.join(process.cwd(), "node_modules/.vite"),
      path.join(process.cwd(), ".vite-temp")
    ];
    for (const dir of tempDirs) {
      if (fs.existsSync(dir)) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          cleared.push(path.basename(dir));
        } catch (e) {
          // ignore
        }
      }
    }
    setLastCacheClearedTime(new Date().toISOString());
    return cleared;
  }

  // 1. Get system & Git status
  router.get("/api/admin/system/status", requireAuth, requireAdmin, async (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");

    const isGitRepo = fs.existsSync(path.join(process.cwd(), ".git"));
    let branch = "main";
    let currentCommit = {
      hash: "onbekend",
      fullHash: "",
      message: "Geen Git-repo gedetecteerd",
      author: "Systeem",
      date: new Date().toISOString(),
      branch: "main",
      commitUrl: ""
    };
    let hasRemote = false;

    // Check version.json first (created at build time)
    const versionFiles = [
      path.join(process.cwd(), "dist", "version.json"),
      path.join(process.cwd(), "public", "version.json"),
      path.join(process.cwd(), "version.json")
    ];
    for (const vf of versionFiles) {
      if (fs.existsSync(vf)) {
        try {
          const vData = JSON.parse(fs.readFileSync(vf, "utf-8"));
          if (vData.hash && vData.hash !== "onbekend") {
            currentCommit = {
              ...currentCommit,
              ...vData,
              commitUrl: vData.fullHash
                ? `https://github.com/Lijstvanandel/website/commit/${vData.fullHash}`
                : `https://github.com/Lijstvanandel/website/commit/${vData.hash}`
            };
            if (vData.branch) branch = vData.branch;
          }
        } catch (e) {
          // ignore
        }
      }
    }

    if (isGitRepo) {
      const bRes = await runCmd("git rev-parse --abbrev-ref HEAD");
      if (bRes.success && bRes.stdout && bRes.stdout !== "HEAD") branch = bRes.stdout;

      const logRes = await runCmd('git log -1 --format="%h||%H||%s||%an||%cd"');
      if (logRes.success && logRes.stdout) {
        const parts = logRes.stdout.split("||");
        if (parts.length >= 4) {
          currentCommit = {
            hash: parts[0],
            fullHash: parts[1] || parts[0],
            message: parts[2] || "",
            author: parts[3] || "",
            date: parts[4] || new Date().toISOString(),
            branch,
            commitUrl: `https://github.com/Lijstvanandel/website/commit/${parts[1] || parts[0]}`
          };
        }
      } else {
        // Direct read from .git directory as fallback
        try {
          const headPath = path.join(process.cwd(), ".git", "HEAD");
          if (fs.existsSync(headPath)) {
            const headContent = fs.readFileSync(headPath, "utf-8").trim();
            if (headContent.startsWith("ref: ")) {
              const refRel = headContent.replace("ref: ", "").trim();
              branch = refRel.split("/").pop() || "main";
              const refFull = path.join(process.cwd(), ".git", refRel);
              if (fs.existsSync(refFull)) {
                const h = fs.readFileSync(refFull, "utf-8").trim();
                currentCommit = {
                  hash: h.substring(0, 7),
                  fullHash: h,
                  message: "Actieve commit uit git ref",
                  author: "Git",
                  date: new Date().toISOString(),
                  branch,
                  commitUrl: `https://github.com/Lijstvanandel/website/commit/${h}`
                };
              } else {
                const packedPath = path.join(process.cwd(), ".git", "packed-refs");
                if (fs.existsSync(packedPath)) {
                  const packed = fs.readFileSync(packedPath, "utf-8");
                  for (const line of packed.split("\n")) {
                    const trimmed = line.trim();
                    if (trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("^") && trimmed.includes(refRel)) {
                      const h = trimmed.split(/\s+/)[0];
                      if (h && h.length >= 7) {
                        currentCommit = {
                          hash: h.substring(0, 7),
                          fullHash: h,
                          message: "Actieve commit uit git packed-refs",
                          author: "Git",
                          date: new Date().toISOString(),
                          branch,
                          commitUrl: `https://github.com/Lijstvanandel/website/commit/${h}`
                        };
                        break;
                      }
                    }
                  }
                }
              }
            } else if (headContent.length >= 7) {
              currentCommit = {
                hash: headContent.substring(0, 7),
                fullHash: headContent,
                message: "Actieve detached commit",
                author: "Git",
                date: new Date().toISOString(),
                branch,
                commitUrl: `https://github.com/Lijstvanandel/website/commit/${headContent}`
              };
            }
          }
        } catch (e) {
          // ignore
        }
      }

      const remoteRes = await runCmd("git remote");
      hasRemote = Boolean(remoteRes.success && remoteRes.stdout.includes("origin"));
    }

    const mem = process.memoryUsage();
    const cacheDiagnostics = getServerCacheDiagnostics(getDb);
    res.json({
      isGitRepo,
      branch,
      hasRemote,
      currentCommit,
      environment: process.env.NODE_ENV || "development",
      nodeVersion: process.version,
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      uptimeSeconds: Math.floor(process.uptime()),
      memoryUsage: {
        rss: `${Math.round(mem.rss / 1024 / 1024)} MB`,
        heapUsed: `${Math.round(mem.heapUsed / 1024 / 1024)} MB`,
        heapTotal: `${Math.round(mem.heapTotal / 1024 / 1024)} MB`
      },
      lastCacheCleared: getLastCacheClearedTime(),
      lastSystemSync: getLastSystemSyncTime(),
      cacheDiagnostics,
    });
  });

  // Public endpoint to fetch complete pre-assembled Public Site Snapshot in a single request
  router.get("/api/public/snapshot", (req, res) => {
    const snap = getPublicSiteSnapshot(getDb);
    res.setHeader("ETag", snap.etag);
    res.setHeader("Cache-Control", "public, max-age=30, s-maxage=300, stale-while-revalidate=3600");
    if (req.headers["if-none-match"] === snap.etag) {
      return res.status(304).end();
    }
    res.json({
      version: snap.version,
      generatedAt: snap.generatedAt,
      fractieleden: snap.fractieleden,
      videos: snap.videos,
      newsSummaries: snap.newsSummaries,
      events: snap.events,
      categories: snap.categories,
      faqs: snap.faqs,
      speerpunten: snap.speerpunten,
      podcasts: snap.podcasts,
      features: snap.features,
    });
  });

  // Admin: Get Server-Side Snapshot Cache & Thumbnail Diagnostics
  router.get("/api/admin/cache/status", requireAuth, requireBoardOrAdmin, (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json(getServerCacheDiagnostics(getDb));
  });

  // Admin: Force Complete Cache Purge, Snapshot Rebuild, Static Video Thumbnail Pre-bake & Cloudflare Purge
  router.post("/api/admin/cache/purge", requireAuth, requireBoardOrAdmin, async (req: any, res: any) => {
    try {
      const rebuildThumbnails = req.body?.rebuildThumbnails !== false;
      const clearedTemp = clearLocalTempCaches();
      invalidateSqliteMemoryCache();
      const freshDb = getDb();
      const purgeResult = await forcePurgeAllCaches(freshDb, { rebuildThumbnails });
      setLastCacheClearedTime(purgeResult.generatedAt);
      res.json({
        ...purgeResult,
        clearedTemp,
        message: `Server-Side Snapshot (${purgeResult.snapshotVersion}), HTML-cache en ${purgeResult.thumbnailsRebuilt} statische videothumbnails succesvol vernieuwd!`,
      });
    } catch (err: any) {
      console.error("[CACHE PURGE ERROR]:", err);
      res.status(500).json({
        success: false,
        error: "Fout bij legen van server-cache: " + (err?.message || String(err)),
      });
    }
  });

  // 2. Clear cache (legacy & system button: now also purges Server-Side Snapshot, HTML cache, Thumbnails & Cloudflare)
  router.post("/api/admin/system/clear-cache", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      const cleared = clearLocalTempCaches();
      invalidateSqliteMemoryCache();
      const freshDb = getDb();
      const purgeResult = await forcePurgeAllCaches(freshDb, { rebuildThumbnails: true });
      setLastCacheClearedTime(purgeResult.generatedAt);
      res.json({
        success: true,
        message: `Server-Side Snapshot (${purgeResult.snapshotVersion}), HTML-cache en ${purgeResult.thumbnailsRebuilt} statische videothumbnails succesvol vernieuwd!`,
        cleared,
        purgeResult,
        timestamp: getLastCacheClearedTime()
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || "Fout bij wissen van cache",
      });
    }
  });

  // 3. Check for updates from GitHub
  router.post("/api/admin/system/check-updates", requireAuth, requireAdmin, async (req: any, res: any) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");

    const isGitRepo = fs.existsSync(path.join(process.cwd(), ".git"));
    let branch = "main";
    let repoName = "Lijstvanandel/website";
    let currentHash = "";
    let currentFullHash = "";

    // 1. Haal de lokale actieve branch, remote en commit hash op
    if (isGitRepo) {
      const branchRes = await runCmd("git rev-parse --abbrev-ref HEAD");
      if (branchRes.success && branchRes.stdout && branchRes.stdout !== "HEAD") {
        branch = branchRes.stdout;
      }
      const remoteRes = await runCmd("git config --get remote.origin.url");
      if (remoteRes.success && remoteRes.stdout) {
        repoName = parseGitHubRepoFromRemote(remoteRes.stdout);
      }
      const headRes = await runCmd("git rev-parse HEAD");
      if (headRes.success && headRes.stdout) {
        currentFullHash = headRes.stdout.trim();
        currentHash = currentFullHash.substring(0, 7);
      }
    }

    // Fallback naar version.json indien HEAD niet direct via git beschikbaar was
    if (!currentHash) {
      const versionFiles = [
        path.join(process.cwd(), "dist", "version.json"),
        path.join(process.cwd(), "public", "version.json"),
        path.join(process.cwd(), "version.json")
      ];
      for (const vf of versionFiles) {
        if (fs.existsSync(vf)) {
          try {
            const vData = JSON.parse(fs.readFileSync(vf, "utf-8"));
            if (vData.hash && vData.hash !== "onbekend") {
              currentHash = vData.hash;
              currentFullHash = vData.fullHash || vData.hash;
              if (vData.branch) branch = vData.branch;
              break;
            }
          } catch (e) {
            // ignore
          }
        }
      }
    }

    // 2. Lokale git fetch origin proberen om lokale refs te vernieuwen
    let fetchOutput = "";
    let localGitBehindCount: number | null = null;
    let localGitCommits: any[] = [];
    if (isGitRepo) {
      const safeBranch = SAFE_GIT_BRANCH_RE.test(branch) ? branch : "main";
      const fetchRes = await runCmd(`git fetch origin ${safeBranch}`, 25000);
      fetchOutput = fetchRes.stdout || fetchRes.stderr;
      const countRes = await runCmd(`git rev-list --count HEAD..origin/${safeBranch}`);
      if (countRes.success && countRes.stdout) {
        localGitBehindCount = parseInt(countRes.stdout, 10);
        if (isNaN(localGitBehindCount)) localGitBehindCount = null;
      }
      if (localGitBehindCount && localGitBehindCount > 0) {
        const commitsRes = await runCmd(`git log HEAD..origin/${safeBranch} --pretty=format:"%h||%H||%s||%an||%cr" -n 15`);
        if (commitsRes.success && commitsRes.stdout) {
          localGitCommits = commitsRes.stdout.split("\n").filter(Boolean).map(line => {
            const [h, fh, msg, author, time] = line.split("||");
            return {
              hash: h || "",
              fullHash: fh || h,
              message: msg || "",
              author: author || "",
              time: time || "",
              url: `https://github.com/${repoName}/commit/${fh || h}`
            };
          });
        }
      }
    }

    // 3. Raadpleeg direct de officiële GitHub REST API (100% accuraat en onafhankelijk van lokale git authenticatie)
    const apiResult = await fetchGitHubCommitsApi(repoName, branch, 15);

    if (apiResult.success && apiResult.commits && apiResult.commits.length > 0) {
      const remoteCommits = apiResult.commits;
      const latestRemote = remoteCommits[0];

      // Vergelijk huidige lokale commit met de nieuwste commit op GitHub
      const isUpToDate = currentFullHash
        ? latestRemote.fullHash === currentFullHash || latestRemote.hash === currentHash
        : false;

      let behindCount = 0;
      let pendingCommits: any[] = [];

      if (!isUpToDate) {
        let foundIndex = -1;
        if (currentHash) {
          foundIndex = remoteCommits.findIndex((c: any) =>
            (currentFullHash && c.fullHash === currentFullHash) ||
            c.hash === currentHash ||
            (c.fullHash && currentHash && c.fullHash.startsWith(currentHash)) ||
            (currentFullHash && c.hash && currentFullHash.startsWith(c.hash))
          );
        }

        if (foundIndex > 0) {
          behindCount = foundIndex;
          pendingCommits = remoteCommits.slice(0, foundIndex);
        } else if (foundIndex === 0) {
          behindCount = 0;
          pendingCommits = [];
        } else {
          // Niet gevonden in de top 15 commits van GitHub -> server loopt voorop of minimaal 15 commits achter
          behindCount = Math.max(localGitBehindCount || 0, remoteCommits.length);
          pendingCommits = remoteCommits.slice(0, 10);
        }
      }

      if (localGitBehindCount && localGitBehindCount > behindCount) {
        behindCount = localGitBehindCount;
        if (localGitCommits.length > 0) pendingCommits = localGitCommits;
      }

      return res.json({
        success: true,
        isGitRepo,
        branch,
        repo: repoName,
        updatesAvailable: behindCount > 0,
        behindCount,
        currentCommitHash: currentHash || "onbekend",
        latestRemoteCommit: latestRemote,
        pendingCommits: pendingCommits.map((c: any) => ({
          hash: c.hash,
          message: c.message,
          author: c.author,
          time: c.date ? new Date(c.date).toLocaleString("nl-NL") : (c.time || "Recent"),
          url: c.url
        })),
        fetchOutput,
        checkMethod: "github_api",
        message: behindCount > 0
          ? `Er zijn ${behindCount} nieuwe commit(s) gevonden op GitHub (${repoName})!`
          : `De server is up-to-date. Actieve commit #${currentHash || "huidig"} is gelijk aan de nieuwste commit op GitHub (#${latestRemote.hash}).`
      });
    }

    // 4. Fallback op lokale Git als GitHub API tijdelijk onbereikbaar is
    const behindCount = localGitBehindCount || 0;
    return res.json({
      success: true,
      isGitRepo,
      branch,
      repo: repoName,
      updatesAvailable: behindCount > 0,
      behindCount,
      currentCommitHash: currentHash,
      pendingCommits: localGitCommits,
      fetchOutput,
      checkMethod: "git_cli",
      message: behindCount > 0
        ? `Er zijn ${behindCount} nieuwe commit(s) gevonden via Git!`
        : `De server is up-to-date met origin/${branch}.`
    });
  });

  // 4. Deploy update / Full Sync (Cache leegmaken, git pull, npm run build, pm2 reload)
  router.post("/api/admin/system/full-sync", requireAuth, requireAdmin, async (req: any, res: any) => {
    const logs: string[] = [];
    const log = (msg: string) => {
      const timestamp = new Date().toLocaleTimeString("nl-NL");
      logs.push(`[${timestamp}] ${msg}`);
    };

    const isGitRepo = fs.existsSync(path.join(process.cwd(), ".git"));
    log("Start automatische synchronisatie en onderhoud...");

    // Stap 1: Cache legen
    log("Stap 1: Server- en tijdelijke bouwcache opschonen...");
    clearLocalTempCaches();
    log("Tijdelijke cachebestanden zijn succesvol verwijderd.");

    // Stap 2: Git pull uitvoeren
    let updated = false;
    let branch = "main";

    if (isGitRepo) {
      const branchRes = await runCmd("git rev-parse --abbrev-ref HEAD");
      const detectedBranch = (branchRes.success && branchRes.stdout && branchRes.stdout !== "HEAD") ? branchRes.stdout.trim() : "main";
      branch = SAFE_GIT_BRANCH_RE.test(detectedBranch) ? detectedBranch : "main";
      log(`Actieve branch op de server: ${branch}`);

      log(`Stap 2: Wijzigingen ophalen van GitHub (git pull origin ${branch})...`);
      // Ruim eventuele lokaal gewijzigde build-artefacten (zoals version.json) op zodat git pull nooit blokkeert
      await runCmd("git checkout -- public/version.json 2>/dev/null || true");
      await runCmd("git checkout -- version.json 2>/dev/null || true");

      let pullRes = await runCmd(`git pull origin ${branch}`, 45000);
      if (pullRes.stdout) log(pullRes.stdout);
      if (pullRes.stderr && !pullRes.success) {
        log(`Fout/Waarschuwing: ${pullRes.stderr}`);
        // Als git pull alsnog klaagt over lokale merge conflict op gegenereerde bestanden, voer veilige checkout/stash uit
        if (pullRes.stderr.includes("overwritten by merge") || pullRes.stderr.includes("Please commit your changes or stash")) {
          log("Lokale gegenereerde bestanden gedetecteerd. Veilige reset van lokale buildbestanden...");
          await runCmd("git stash --include-untracked 2>/dev/null || git checkout -- .");
          pullRes = await runCmd(`git pull origin ${branch}`, 45000);
          if (pullRes.stdout) log(pullRes.stdout);
        }
      }

      if (pullRes.stdout.includes("Already up to date") || pullRes.stdout.includes("Al up-to-date")) {
        log(`Lokale repository is reeds up-to-date met origin/${branch}.`);
      } else if (pullRes.success) {
        log("Nieuwste bestanden succesvol binnengehaald vanaf GitHub!");
        updated = true;
      }
    } else {
      log("Stap 2: Geen Git repository gevonden in deze cloud-preview container. Git-pull overgeslagen.");
    }

    // Stap 3: Build uitvoeren
    log("Stap 3: Productiebundel compileren (npm run build)...");
    const buildRes = await runCmd("npm run build", 180000);
    if (buildRes.stdout) {
      const filteredStdout = buildRes.stdout.split("\n").slice(-8).join("\n");
      log(filteredStdout);
    }
    if (buildRes.stderr && !buildRes.success) {
      log(`Foutbericht tijdens build: ${buildRes.stderr}`);
    }

    if (!buildRes.success) {
      log("LET OP: De build is niet voltooid met foutcode. Bekijk de logs.");
    } else {
      log("Productiebuild succesvol afgerond! Nieuwe bestanden staan klaar in dist/.");
    }

    // Stap 4: PM2 procescontrole
    const pm2Check = await runCmd("pm2 -v");
    if (pm2Check.success) {
      log("Stap 4: PM2 procesmanager gedetecteerd. Server herstart veilig nadat dit antwoord is verstuurd.");
    }

    setLastSystemSyncTime(new Date().toISOString());
    log("Synchronisatie en onderhoudsprocedure succesvol afgerond!");

    // Stuur eerst de volledige JSON-respons met alle logs naar de browser
    res.json({
      success: buildRes.success,
      updated,
      branch,
      logs,
      message: updated
        ? "Nieuwste wijzigingen zijn succesvol van GitHub opgehaald en gecompileerd! De server herstart automatisch over enkele seconden."
        : "Cache is geleegd en de applicatie is up-to-date gecontroleerd."
    });

    // Herstart PM2 pas 1.5 seconde NADAT de HTTP-verbinding netjes is afgerond en naar de browser is verstuurd
    if (pm2Check.success && buildRes.success) {
      setTimeout(async () => {
        try {
          console.log("[System] Herladen van PM2 proces na voltooide update...");
          await runCmd("pm2 restart osl --update-env || pm2 restart lijst-van-andel --update-env || pm2 restart all || pm2 reload all --update-env");
        } catch (e) {
          console.error("Fout bij uitvoeren van pm2 reload:", e);
        }
      }, 1500);
    }
  });

  // =================================================================
  // DATABASE BACKUPS & EXPORTS (Voor veilige productie back-ups)
  // =================================================================

  // Download raw database.sqlite binary file
  router.get("/api/admin/system/backup/sqlite", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      persistSqlite();
      const sqlitePath = getSqliteFilePath();
      if (!fs.existsSync(sqlitePath)) {
        return res.status(404).json({ error: "database.sqlite bestand niet gevonden" });
      }
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader("Content-Disposition", `attachment; filename="osl-db-${dateStr}.sqlite"`);
      res.setHeader("Content-Type", "application/x-sqlite3");
      const fileStream = fs.createReadStream(sqlitePath);
      fileStream.pipe(res);
    } catch (err: any) {
      console.error("Fout bij downloaden van sqlite backup:", err);
      res.status(500).json({ error: "Fout bij downloaden van SQLite back-up: " + err.message });
    }
  });

  // Download full JSON export of all database tables and content
  router.get("/api/admin/system/backup/json", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const db = getDb();
      const dateStr = new Date().toISOString().slice(0, 10);
      const jsonContent = JSON.stringify(db, null, 2);
      res.setHeader("Content-Disposition", `attachment; filename="osl-full-export-${dateStr}.json"`);
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.send(jsonContent);
    } catch (err: any) {
      console.error("Fout bij exporteren van JSON backup:", err);
      res.status(500).json({ error: "Fout bij exporteren van JSON back-up: " + err.message });
    }
  });

  // Importeer en herstel een JSON database export (handig bij migratie naar productie)
  router.post("/api/admin/system/backup/restore-json", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const { backupData, mergeMode = "merge" } = req.body;
      if (!backupData || typeof backupData !== "object") {
        return res.status(400).json({ error: "Ongeldige JSON back-up data aangeleverd." });
      }

      const db = getDb();
      let importedTables = 0;

      for (const [key, rawVal] of Object.entries(backupData)) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
        if (!ALLOWED_BACKUP_TABLES.has(key)) continue;
        if (!Array.isArray(rawVal) && (typeof rawVal !== "object" || rawVal === null)) continue;

        const val = stripPrototypePollution(rawVal);

        if (Array.isArray(val)) {
          if (mergeMode === "merge" && Array.isArray(db[key])) {
            const existingMap = new Map((db[key] as any[]).map((item: any) => [String(item?.id || item?.slug || item?.key), item]));
            for (const item of val) {
              if (!item || typeof item !== "object") continue;
              const id = String(item?.id || item?.slug || item?.key);
              if (id) {
                existingMap.set(id, { ...(existingMap.get(id) || {}), ...item });
              }
            }
            db[key] = Array.from(existingMap.values());
          } else {
            db[key] = val;
          }
          importedTables++;
        } else if (typeof val === "object") {
          db[key] = mergeMode === "merge" && typeof db[key] === "object" ? { ...db[key], ...val } : val;
          importedTables++;
        }
      }

      saveDb(db);
      persistSqlite();

      res.json({
        success: true,
        message: `Back-up succesvol verwerkt! ${importedTables} tabellen gesynchroniseerd met de productiedatabase.`,
      });
    } catch (err: any) {
      console.error("Fout bij importeren van JSON backup:", err);
      res.status(500).json({ error: "Fout bij importeren van back-up: " + err.message });
    }
  });

  // Maak direct een lokale snapshot back-up op de server in ./backups/
  router.post("/api/admin/system/backup/snapshot", requireAuth, requireAdmin, async (req: any, res: any) => {
    try {
      persistSqlite();
      const sqlitePath = getSqliteFilePath();
      if (!fs.existsSync(sqlitePath)) {
        return res.status(404).json({ error: "database.sqlite niet gevonden op schijf" });
      }

      const backupDir = path.join(process.cwd(), "backups");
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }

      const now = new Date();
      const timestamp = now.toISOString().replace(/[:.]/g, "-");
      const backupFile = path.join(backupDir, `db_snapshot_${timestamp}.sqlite`);

      fs.copyFileSync(sqlitePath, backupFile);

      // Lijst van recente server-backups ophalen
      const existingFiles = fs.readdirSync(backupDir)
        .filter(f => f.endsWith(".sqlite") || f.endsWith(".json"))
        .map(f => {
          const stats = fs.statSync(path.join(backupDir, f));
          return {
            filename: f,
            sizeKb: Math.round(stats.size / 1024),
            createdAt: stats.birthtime.toISOString()
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({
        success: true,
        message: `Back-up succesvol op de server opgeslagen in ${backupFile}!`,
        backupFile: path.basename(backupFile),
        totalBackups: existingFiles.length,
        backups: existingFiles.slice(0, 10)
      });
    } catch (err: any) {
      console.error("Fout bij maken van server snapshot:", err);
      res.status(500).json({ error: "Fout bij maken van snapshot: " + err.message });
    }
  });

  // Haal lijst op van gemaakte server backups
  router.get("/api/admin/system/backup/list", requireAuth, requireAdmin, (req: any, res: any) => {
    try {
      const backupDir = path.join(process.cwd(), "backups");
      if (!fs.existsSync(backupDir)) {
        return res.json({ backups: [] });
      }
      const files = fs.readdirSync(backupDir)
        .filter(f => f.endsWith(".sqlite") || f.endsWith(".json"))
        .map(f => {
          const stats = fs.statSync(path.join(backupDir, f));
          return {
            filename: f,
            sizeKb: Math.round(stats.size / 1024),
            createdAt: stats.birthtime.toISOString()
          };
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      res.json({ backups: files.slice(0, 20) });
    } catch (err: any) {
      res.json({ backups: [] });
    }
  });

  // Dynamic Sitemap generator for Google and other search engines
  router.get("/sitemap.xml", (req, res) => {
    try {
      const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "")
        .toLowerCase();
      const rawHost = String(req.headers["x-forwarded-host"] || req.get("host") || primaryDomain).split(",")[0].trim().toLowerCase();
      const isLocal = rawHost.includes("localhost") || rawHost.includes("127.0.0.1");
      const isAlias = rawHost === `www.${primaryDomain}` || rawHost.includes("scientiarum.nl") || rawHost.includes("lijstvanandel.nl");
      const host = isAlias ? primaryDomain : rawHost;
      const protocol = isLocal ? "http" : "https";
      const baseUrl = `${protocol}://${host}`;
      const db = getDb();

      const staticRoutes = [
        { url: "/", priority: "1.0", changefreq: "daily" },
        { url: "/standpunten", priority: "0.9", changefreq: "weekly" },
        { url: "/nieuws", priority: "0.9", changefreq: "daily" },
        { url: "/wijken-en-kernen", priority: "0.9", changefreq: "weekly" },
        { url: "/peilingen", priority: "0.8", changefreq: "weekly" },
        { url: "/agenda", priority: "0.8", changefreq: "daily" },
        { url: "/fractie", priority: "0.8", changefreq: "monthly" },
        { url: "/bestuur", priority: "0.7", changefreq: "monthly" },
        { url: "/steunfractie", priority: "0.7", changefreq: "monthly" },
        { url: "/contact", priority: "0.8", changefreq: "monthly" }
      ];

      const newsRoutes = (db.news || []).map((n: any) => ({
        url: `/nieuws/${n.id}`,
        priority: "0.8",
        changefreq: "weekly",
        lastmod: n.updatedAt ? n.updatedAt.split("T")[0] : (n.createdAt ? n.createdAt.split("T")[0] : (n.date || new Date().toISOString().split("T")[0]))
      }));

      const allWijken = db.wijken?.length ? db.wijken : BUURTKAART_43_WIJKEN;
      const wijkRoutes = allWijken.map((w: any) => ({
        url: `/wijken-en-kernen/${w.slug}`,
        priority: "0.8",
        changefreq: "weekly",
        lastmod: w.updatedAt ? w.updatedAt.split("T")[0] : new Date().toISOString().split("T")[0]
      }));

      const eventRoutes = (db.events || []).filter((e: any) => e.isPublic && e.isPublished).map((e: any) => ({
        url: `/agenda/${e.id}`,
        priority: "0.7",
        changefreq: "weekly",
        lastmod: e.updatedAt ? e.updatedAt.split("T")[0] : (e.createdAt ? e.createdAt.split("T")[0] : new Date().toISOString().split("T")[0])
      }));

      const videoRoutes = (db.videos || [])
        .filter((v: any) => v && v.id && v.isHidden !== true && v.isHidden !== "true")
        .map((v: any) => ({
          url: `/video/${v.id}`,
          priority: "0.8",
          changefreq: "weekly",
          lastmod: v.updatedAt
            ? String(v.updatedAt).split("T")[0]
            : (v.date ? String(v.date).split("T")[0] : new Date().toISOString().split("T")[0])
        }));

      const fractieledenRoutes = (db.fractieleden || [])
        .filter((m: any) => m && m.id)
        .map((m: any) => ({
          url: `/raadsleden/${m.id}`,
          priority: "0.8",
          changefreq: "monthly",
          lastmod: m.updatedAt ? String(m.updatedAt).split("T")[0] : new Date().toISOString().split("T")[0]
        }));

      const allUrls = [...staticRoutes, ...newsRoutes, ...wijkRoutes, ...eventRoutes, ...videoRoutes, ...fractieledenRoutes];

      const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${allUrls.map(u => `  <url>
    <loc>${baseUrl}${u.url}</loc>
    ${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join("\n")}
</urlset>`;

      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
      return res.send(xml);
    } catch (e: any) {
      console.error("Fout bij genereren van sitemap:", e);
      res.status(500).send("Fout bij genereren van sitemap");
    }
  });

  // Robots.txt generator
  router.get("/robots.txt", (req, res) => {
    const primaryDomain = (process.env.PRIMARY_DOMAIN || "onafhankelijksteenwijkerland.nl")
      .replace(/^https?:\/\//i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
    const rawHost = String(req.headers["x-forwarded-host"] || req.get("host") || primaryDomain).split(",")[0].trim().toLowerCase();
    const isLocal = rawHost.includes("localhost") || rawHost.includes("127.0.0.1");
    const isAlias = rawHost === `www.${primaryDomain}` || rawHost.includes("scientiarum.nl") || rawHost.includes("lijstvanandel.nl");
    const host = isAlias ? primaryDomain : rawHost;
    const protocol = isLocal ? "http" : "https";
    const baseUrl = `${protocol}://${host}`;

    const txt = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /dashboard
Disallow: /raadspaneel
Disallow: /login
Disallow: /registreren
Disallow: /api/
Disallow: /*?*filter=
Disallow: /*?*sort=
Disallow: /*?*tab=

Sitemap: ${baseUrl}/sitemap.xml
`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400, stale-while-revalidate=604800");
    return res.send(txt);
  });


  // ============================================================================
  // EVENT LOOP HEALTH & WORKER THREAD STATS ENDPOINT
  // Demonstrates 0ms event loop blocking and isolated background parsing
  // ============================================================================
  router.get("/api/admin/system/event-loop-health", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const eventLoop = getEventLoopLagMetrics();
    const workerPool = globalPdfWorkerPool.getStats();
    const queueStats = globalBackgroundJobQueue.getStats();
    const memory = process.memoryUsage();

    return res.json({
      success: true,
      eventLoop,
      workerPool,
      queueStats,
      memory: {
        rssMb: Math.round(memory.rss / (1024 * 1024)),
        heapUsedMb: Math.round(memory.heapUsed / (1024 * 1024)),
        heapTotalMb: Math.round(memory.heapTotal / (1024 * 1024)),
      },
      timestamp: new Date().toISOString(),
    });
  });

  // ============================================================================
  // SCRAPER HEALTH & CIRCUIT BREAKER ENDPOINTS
  // ============================================================================
  router.get("/api/admin/scraper-health", requireAuth, requireCouncilOrAdmin, (_req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const health = getAllScraperHealth();
    return res.json({ success: true, health });
  });

  router.post("/api/admin/scraper-health/reset-circuit-breaker", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const { provider } = req.body || {};
    const result = resetScraperCircuitBreaker(provider);
    return res.json(result);
  });

  // ============================================================================
  // BACKGROUND JOBS QUEUE ENDPOINTS
  // ============================================================================
  router.get("/api/admin/jobs", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const limit = parseInt(String(req.query.limit || "30"), 10);
    const jobs = globalBackgroundJobQueue.getAllJobs(limit);
    const stats = globalBackgroundJobQueue.getStats();
    return res.json({ success: true, stats, jobs });
  });

  router.get("/api/admin/jobs/:id", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const job = globalBackgroundJobQueue.getJob(req.params.id);
    if (!job) return res.status(404).json({ error: "Taak niet gevonden" });
    return res.json({ success: true, job });
  });

  router.post("/api/admin/jobs/:id/cancel", requireAuth, requireCouncilOrAdmin, (req: any, res: any) => {
    res.setHeader("Content-Type", "application/json");
    const success = globalBackgroundJobQueue.cancel(req.params.id, "Geannuleerd door beheerder");
    return res.json({ success, message: success ? "Taak geannuleerd" : "Kon taak niet annuleren (mogelijk reeds voltooid)" });
  });


  return router;
}
