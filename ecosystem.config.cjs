const fs = require("fs");
const path = require("path");

function stripInlineComment(rawVal) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < rawVal.length; i++) {
    const ch = rawVal[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(rawVal[i - 1])) {
        return rawVal.slice(0, i).trim();
      }
    }
  }
  return rawVal.trim();
}

function getEnvConfig(customEnvFile) {
  const env = {};
  const explicitPath =
    (typeof customEnvFile === "string" && customEnvFile.trim()) ||
    (process.env.ENV_FILE && String(process.env.ENV_FILE).trim()) ||
    "";
  const localEnvPath = path.join(__dirname, ".env");
  const defaultExternalEnv = "/etc/osl/website.env";
  const isOslProjectDir = /(^|[\\/])(lijst-van-andel|osl|onafhankelijksteenwijkerland)([\\/]|$)/i.test(__dirname);

  let envPath = localEnvPath;
  if (explicitPath) {
    envPath = path.resolve(explicitPath);
  } else if (fs.existsSync(localEnvPath)) {
    envPath = localEnvPath;
  } else if (isOslProjectDir && fs.existsSync(defaultExternalEnv)) {
    envPath = defaultExternalEnv;
  }

  if (fs.existsSync(envPath)) {
    try {
      const content = fs.readFileSync(envPath, "utf-8");
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const normalized = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
        const eqIdx = normalized.indexOf("=");
        if (eqIdx > 0) {
          const key = normalized.slice(0, eqIdx).trim();
          let val = stripInlineComment(normalized.slice(eqIdx + 1).trim());
          if (
            (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
            (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
          ) {
            val = val.slice(1, -1);
          }
          if (key) {
            env[key] = val;
          }
        }
      }
    } catch (e) {
      console.error(`[PM2 ECOSYSTEM] Fout bij inlezen ${envPath}:`, e.message);
    }
  }
  return env;
}

const loadedEnv = getEnvConfig();
const appName = (process.env.PM2_APP_NAME || loadedEnv.PM2_APP_NAME || "lijst-van-andel").trim();

module.exports = {
  apps: [
    {
      name: appName,
      script: "./dist/server.cjs",
      // Enkele fork-instance voorkomt SQLITE_BUSY tussen workers; avgRetentionService.ts bewaakt
      // daarnaast expliciet NODE_APP_INSTANCE === "0" + een cross-process lockfile.
      exec_mode: "fork",
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: "1G",
      env: {
        NODE_ENV: "production",
        ...loadedEnv,
      },
    },
  ],
};
