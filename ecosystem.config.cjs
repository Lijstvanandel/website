const fs = require("fs");
const path = require("path");

function getEnvConfig() {
  const env = {};
  const envPath = path.join(__dirname, ".env");
  if (fs.existsSync(envPath)) {
    try {
      const content = fs.readFileSync(envPath, "utf-8");
      for (const line of content.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx > 0) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          env[key] = val;
        }
      }
    } catch (e) {
      console.error("[PM2 ECOSYSTEM] Fout bij inlezen .env:", e.message);
    }
  }
  return env;
}

module.exports = {
  apps: [
    {
      name: "lijst-van-andel",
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
        ...getEnvConfig(),
      },
    },
  ],
};
