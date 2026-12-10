#!/usr/bin/env bash
set -euo pipefail

# Veilige VPS-deployment voor Onafhankelijk Steenwijkerland:
# 1. Schone dependency-installatie (npm ci) + kwetsbaarheidscontrole (npm audit)
# 2. Verplichte Vitest security-testsuite (blokkeert deployment direct bij falen)
# 3. Productiebuild (Vite + esbuild serverbundel)
# 4. Schone PM2-herstart via ecosystem.config.cjs + directe /api/health controle

echo "[1/5] Afhankelijkheden schoon installeren (npm ci)..."
npm ci

echo "[2/5] Kwetsbaarheidscontrole uitvoeren (npm audit --omit=dev --audit-level=high)..."
npm audit --omit=dev --audit-level=high

echo "[3/5] Beveiligings- en regressietests uitvoeren (npm test)..."
npm test

echo "[4/5] Productiebuild maken (npm run build)..."
npm run build

echo "[5/5] PM2 applicatie herladen via ecosystem.config.cjs..."
if command -v pm2 >/dev/null 2>&1; then
  pm2 startOrReload ecosystem.config.cjs --update-env
  pm2 save
  echo "Healthcheck uitvoeren op http://127.0.0.1:3000/api/health..."
  sleep 2
  curl -fsS http://127.0.0.1:3000/api/health > /dev/null
  echo "Deployment succesvol afgerond en /api/health reageert gezond."
else
  echo "Build & tests geslaagd. PM2 niet gevonden op PATH; herstart de server handmatig."
fi
