#!/usr/bin/env bash
set -euo pipefail

# Veilige VPS-deployment voor Onafhankelijk Steenwijkerland:
# 1. Verplichte Vitest security-testsuite (blokkeert deployment direct bij falen)
# 2. Productiebuild (Vite + esbuild serverbundel)
# 3. Schone PM2-herstart via ecosystem.config.cjs

echo "[1/3] Beveiligings- en regressietests uitvoeren (npm test)..."
npm test

echo "[2/3] Productiebuild maken (npm run build)..."
npm run build

echo "[3/3] PM2 applicatie herladen via ecosystem.config.cjs..."
if command -v pm2 >/dev/null 2>&1; then
  pm2 startOrReload ecosystem.config.cjs --update-env
  pm2 save
  echo "Deployment succesvol afgerond."
else
  echo "Build & tests geslaagd. PM2 niet gevonden op PATH; herstart de server handmatig."
fi
