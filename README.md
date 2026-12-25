# Lokale Politieke Partij Website — Productie & Multi-Site Handleiding (Ubuntu Linux VPS)

Deze handleiding beschrijft stap voor stap hoe u deze full-stack applicatie (React + Vite frontend en Node.js + Express backend met SQLite en een AES-256-GCM versleutelde CRM-kluis) **vanaf nul** installeert op een schone **Ubuntu Linux (24.04 / 26.04 LTS)** VPS — én hoe u **meerdere lokale politieke partijen volledig gescheiden op dezelfde VPS** kunt hosten onder hun eigen domeinnaam, huisstijl, 2FA-naam, e-mail en nieuwsbrief.

---

## 1. Architectuur in het kort

| Onderdeel | Techniek & Locatie |
| :--- | :--- |
| **Frontend** | React 18, TypeScript, Tailwind CSS, PWA — gebouwd naar `dist/` |
| **Backend** | Node.js + Express — gebundeld naar `dist/server.cjs` |
| **Hoofddatabase** | SQLite (`DATABASE_PATH`, aanbevolen buiten Git: `/var/lib/<partij>-data/database.sqlite`) |
| **CRM & Ledenkluis** | Aparte AES-256-GCM versleutelde SQLite (`CRM_VAULT_DATABASE_PATH`, bijv. `/var/lib/<partij>-data/vault_crm_sensitive.sqlite`, `chmod 600`) |
| **Configuratie / Secrets** | Extern `.env`-bestand buiten de Git-map (`/etc/<partij>/website.env`, `chmod 600`), geladen via `ENV_FILE` |
| **Media & Uploads** | `public/uploads/` en `dist/uploads/` (bij grote video-/documentarchieven via Linux `mount --bind` gekoppeld aan een 2e schijf `/mnt/data/<partij>-uploads`) |
| **Process Manager** | PM2 in `fork`-modus (`instances: 1` per partij, voorkomt `SQLITE_BUSY`) |
| **Reverse Proxy & SSL** | Nginx met Let's Encrypt (Certbot) of Cloudflare Full (Strict) SSL |
| **Beveiliging** | UFW firewall, Fail2Ban, HTTP-only sessiecookies, TOTP 2FA, Turnstile/anti-spam, AVG-retentieservice |

---

## 2. Vereisten voor de start

1. Een **Ubuntu 24.04 of 26.04 LTS** VPS (minimaal 2 vCPU, 4 GB RAM voor 1 site; 4 vCPU, 8 GB RAM aanbevolen bij 2+ partijen op dezelfde VPS).
2. SSH-toegang met `sudo`-rechten (bijv. gebruiker `ubuntu`).
3. Een domeinnaam met DNS **A-records** (en optioneel AAAA) richting het IP-adres van de VPS:
   * `@` (`partijnaam.nl`) &rarr; `JE_VPS_IP`
   * `www` (`www.partijnaam.nl`) &rarr; `JE_VPS_IP`
4. Een eigen SMTP-mailbox (bijv. `info@partijnaam.nl`) met correct ingestelde **SPF-, DKIM- en DMARC**-records voor nieuwsbrieven en wachtwoordherstel.

---

## 3. Deel A — Installatie vanaf nul op een lege Ubuntu VPS

> In onderstaande voorbeelden gebruiken we gebruiker `ubuntu`, app-map `/var/www/lijst-van-andel`, datamap `/var/lib/osl-data` en configuratie `/etc/osl/website.env`. Vervang deze namen desgewenst door uw eigen partijnaam.

### Stap 1: Systeem bijwerken en basispakketten installeren

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl wget git ufw fail2ban nginx certbot python3-certbot-nginx \
  build-essential rsync unzip sqlite3 ffmpeg
```

### Stap 2: Firewall (UFW) en Fail2Ban activeren

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw --force enable
sudo ufw status

sudo systemctl enable --now fail2ban
```

*(Gebruikt u Cloudflare als proxy voor uw domein? Dan kunt u later poort 80/443 in UFW beperken tot uitsluitend Cloudflare IP-ranges en Cloudflare Real-IP configureren in `/etc/nginx/conf.d/cloudflare-real-ip.conf`.)*

### Stap 3: Node.js 22 LTS en PM2 installeren

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2

node -v
npm -v
pm2 -v
```

### Stap 4: Mappenstructuur aanmaken (code, data en secrets strikt gescheiden)

Houd databases en geheimen **altijd buiten de Git-projectmap**, zodat een `git pull` of herinstallatie nooit productiegegevens of sleutels kan overschrijven of blootstellen.

```bash
# Projectmap, datamap (SQLite + versleutelde kluis) en configuratiemap
sudo mkdir -p /var/www/lijst-van-andel /var/lib/osl-data /etc/osl

# Eigendomsrechten instellen op de gebruiker waarmee PM2 draait (bijv. ubuntu)
sudo chown -R ubuntu:ubuntu /var/www/lijst-van-andel /var/lib/osl-data /etc/osl
sudo chmod 700 /var/lib/osl-data /etc/osl
```

### Stap 5: Code ophalen via Git

```bash
cd /var/www/lijst-van-andel
git clone <JOUW_GIT_REPOSITORY_URL> .
```

Zorg dat de uploadmappen bestaan:

```bash
mkdir -p /var/www/lijst-van-andel/public/uploads/{fractieleden,videos,news,events,wijken,documents,podcasts,login,dataproducts}
mkdir -p /var/www/lijst-van-andel/dist/uploads
```

### Stap 6 (Optioneel maar aanbevolen): Tweede dataschijf (`/dev/sdb`) voor media/uploads

Heeft uw VPS een tweede opslagschijf (bijv. 200 GB op `/dev/sdb`) voor video's, foto's en PDF-archieven? Koppel deze dan met **Linux `mount --bind`** (gebruik **geen symlinks**, omdat de applicatie via `realpath` padbeveiliging afdwingt).

```bash
# 1. Alleen uitvoeren op een NIEUWE, lege schijf! (Controleer eerst met: sudo blkid /dev/sdb)
sudo mkfs.ext4 -L osl-storage /dev/sdb
sudo mkdir -p /mnt/data

UUID=$(sudo blkid -s UUID -o value /dev/sdb)
echo "UUID=$UUID /mnt/data ext4 defaults,nofail 0 2" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload
sudo mount -a

# 2. Centrale uploadmap op de 2e schijf aanmaken en bind-mounten op public/uploads én dist/uploads
sudo mkdir -p /mnt/data/osl-uploads
sudo chown ubuntu:ubuntu /mnt/data/osl-uploads

echo "/mnt/data/osl-uploads /var/www/lijst-van-andel/public/uploads none bind,nofail 0 0" | sudo tee -a /etc/fstab
echo "/mnt/data/osl-uploads /var/www/lijst-van-andel/dist/uploads none bind,nofail 0 0" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload
sudo mount -a

df -h / /mnt/data
```

> Door zowel `public/uploads` als `dist/uploads` via `mount --bind` aan `/mnt/data/osl-uploads` te koppelen, worden uploads maar **één keer** opgeslagen (geen dubbele schijfruimte) terwijl alle paden en beveiligingscontroles blijven werken.

### Stap 7: Productieconfiguratie aanmaken (`/etc/osl/website.env`)

Genereer eerst sterke unieke sleutels op de server:

```bash
echo "JWT_SECRET=$(openssl rand -base64 32)"
echo "CRM_VAULT_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "TWO_FACTOR_ENCRYPTION_KEY=$(openssl rand -hex 32)"
```

Maak daarna `/etc/osl/website.env` aan (zie `.env.example` voor alle optionele schakelaars):

```bash
cat << 'EOF' | tee /etc/osl/website.env > /dev/null
NODE_ENV=production
PORT=3000
PM2_APP_NAME=lijst-van-andel

# Databases buiten de projectmap
DATABASE_PATH=/var/lib/osl-data/database.sqlite
CRM_VAULT_DATABASE_PATH=/var/lib/osl-data/vault_crm_sensitive.sqlite

# Cryptografische sleutels (vervang door uw zojuist gegenereerde sleutels!)
JWT_SECRET=VERVANG_DOOR_OPENSSL_RAND_BASE64_32
CRM_VAULT_ENCRYPTION_KEY=VERVANG_DOOR_OPENSSL_RAND_HEX_32
TWO_FACTOR_ENCRYPTION_KEY=VERVANG_DOOR_OPENSSL_RAND_HEX_32

# Domein, partij-identiteit & Google Authenticator (2FA) naam
PRIMARY_DOMAIN=onafhankelijksteenwijkerland.nl
PUBLIC_BASE_URL=https://onafhankelijksteenwijkerland.nl
PARTY_NAME=Onafhankelijk Steenwijkerland
PARTY_SHORT_NAME=OSL
PARTY_TAGLINE=Dichtbij de inwoner van Steenwijkerland
PARTY_PORTAL_SUBTITLE=Ledenportaal Steenwijkerland
PARTY_CONTACT_EMAIL=info@onafhankelijksteenwijkerland.nl
PARTY_ADDRESS=Vendelweg 1, 8331 XE Steenwijk
TWO_FACTOR_ISSUER=Onafhankelijk Steenwijkerland

# SMTP e-mail (nieuwsbrieven, wachtwoord vergeten & meldingen)
SMTP_HOST=mail.onafhankelijksteenwijkerland.nl
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=info@onafhankelijksteenwijkerland.nl
SMTP_PASS=UW_SMTP_WACHTWOORD
SMTP_FROM="Onafhankelijk Steenwijkerland" <info@onafhankelijksteenwijkerland.nl>
VAPID_SUBJECT=mailto:info@onafhankelijksteenwijkerland.nl

# Anti-spam (Cloudflare Turnstile aanbevolen; leeg = ingebouwde anti-bot shield)
CAPTCHA_PROVIDER=auto
TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=

# Optioneel: Stripe, Gemini AI & Cloudflare CDN purge
STRIPE_SECRET_KEY=
STRIPE_PUBLISHABLE_KEY=
STRIPE_WEBHOOK_SECRET=
GEMINI_API_KEY=
CLOUDFLARE_ZONE_ID=
CLOUDFLARE_API_TOKEN=

# Module-schakelaars
ENABLE_PODCASTS=1
ENABLE_NEWSLETTER=1
ENABLE_SSO_DATAPRODUCTS=1
ENABLE_COUNCIL_AUDIT_LOGS=1
ENABLE_GOOGLE_PREFERRED_SOURCE=1
EOF

chmod 600 /etc/osl/website.env
```

> **Let op:** Gebruik in bash **nooit** `source /etc/osl/website.env` omdat `SMTP_FROM="Naam" <adres@...>` het `<`-teken bevat (bash ziet dat als bestandsomleiding). `ecosystem.config.cjs` en `server.ts` lezen het `.env`-bestand veilig rechtstreeks in.

### Stap 8: Dependencies installeren, testen en bouwen

```bash
cd /var/www/lijst-van-andel
npm ci
npm test
npm run build
```

Controleer dat zowel `dist/index.html` als `dist/server.cjs` aanwezig zijn.

### Stap 9: Applicatie starten met PM2 & autostart instellen

```bash
cd /var/www/lijst-van-andel
ENV_FILE=/etc/osl/website.env pm2 start ecosystem.config.cjs
pm2 save
```

Controleer of de server gezond draait:

```bash
pm2 status
curl -fsS http://127.0.0.1:3000/api/health && echo ""
```

Stel in dat PM2 automatisch opstart na een herstart van de VPS:

```bash
pm2 startup systemd -u ubuntu --hp /home/ubuntu
```
*(Voer het exacte `sudo env PATH=...`-commando uit dat PM2 teruggeeft.)*

### Stap 10: Eerste Admin-account aanmaken via de CLI

Op een lege installatie maakt u veilig via de terminal uw eerste beheerdersaccount aan (wachtwoord blijft onzichtbaar en komt niet in uw shell-geschiedenis). Schrijf het script eerst naar `/tmp/create-admin.sh` zodat interactieve invoer netjes werkt in PuTTY/SSH:

```bash
cat << 'EOF' > /tmp/create-admin.sh
#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${1:-/var/www/lijst-van-andel}"
ENV_PATH="${2:-/etc/osl/website.env}"
PM2_NAME="${3:-lijst-van-andel}"

cd "$APP_DIR"
pm2 stop "$PM2_NAME" || true

# Veilig env-bestand inladen zonder bash-redirection problemen
while IFS= read -r line || [ -n "$line" ]; do
  [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
  key="${line%%=*}"
  val="${line#*=}"
  key="$(echo "$key" | xargs)"
  [[ "$val" =~ ^\".*\"$ || "$val" =~ ^\'.*\'$ ]] && val="${val:1:${#val}-2}"
  export "$key=$val"
done < "$ENV_PATH"

read -rp "Admin gebruikersnaam: " NEW_ADMIN_USER
read -rp "Admin e-mailadres: " NEW_ADMIN_EMAIL
read -rsp "Wachtwoord (min. 12 tekens): " NEW_ADMIN_PASS
echo ""

NEW_ADMIN_USER="$NEW_ADMIN_USER" NEW_ADMIN_EMAIL="$NEW_ADMIN_EMAIL" NEW_ADMIN_PASS="$NEW_ADMIN_PASS" \
npx tsx -e '
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { initDatabase } from "./src/server/sqliteDatabase.js";
import { loadVaultTable, saveVaultItem, persistVaultSqlite } from "./src/server/vaultDatabase.js";

(async () => {
  const username = (process.env.NEW_ADMIN_USER || "").trim();
  const email = (process.env.NEW_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = (process.env.NEW_ADMIN_PASS || "").trim();
  if (!username || password.length < 12) {
    console.error("Fout: vul een gebruikersnaam en een wachtwoord van minimaal 12 tekens in.");
    process.exit(1);
  }
  await initDatabase();
  const users = loadVaultTable("users");
  const existing = users.find(
    (u: any) =>
      (u.username || "").toLowerCase() === username.toLowerCase() ||
      (email && (u.email || "").toLowerCase() === email)
  );
  const hash = await bcrypt.hash(password, 12);
  const record = existing
    ? { ...existing, username, email: email || existing.email, password: hash, role: "admin", portalApproved: true, isActive: true }
    : {
        id: crypto.randomUUID(),
        username,
        email,
        fullName: username,
        password: hash,
        role: "admin",
        portalApproved: true,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
  saveVaultItem("users", record);
  persistVaultSqlite();
  console.log("✅ Admin-account opgeslagen in versleutelde kluis:", record.username);
})();
'

ENV_FILE="$ENV_PATH" pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
EOF

chmod +x /tmp/create-admin.sh
/tmp/create-admin.sh /var/www/lijst-van-andel /etc/osl/website.env lijst-van-andel
rm -f /tmp/create-admin.sh
```

### Stap 11: Nginx Reverse Proxy & SSL/HTTPS configureren

Maak de Nginx-siteconfiguratie aan (vervang `onafhankelijksteenwijkerland.nl` door uw domein):

```bash
sudo tee /etc/nginx/sites-available/lijst-van-andel << 'EOF'
server {
    listen 80;
    listen [::]:80;
    server_name onafhankelijksteenwijkerland.nl www.onafhankelijksteenwijkerland.nl;

    client_max_body_size 600M;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_comp_level 6;
    gzip_types text/plain text/css text/xml application/json application/javascript application/rss+xml image/svg+xml;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    # Privé-documenten NOOIT rechtstreeks via Nginx serveren (lopen altijd via Express auth)
    location ^~ /uploads/fractiestukken/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    # Publieke uploads rechtstreeks uitserveren
    location /uploads/ {
        alias /var/www/lijst-van-andel/public/uploads/;
        expires 30d;
        add_header Cache-Control "public, max-age=2592000";
        try_files $uri @node_uploads;
    }

    location @node_uploads {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 120;
    }
}
EOF

sudo ln -sf /etc/nginx/sites-available/lijst-van-andel /etc/nginx/sites-enabled/lijst-van-andel
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx
```

SSL-certificaat activeren met Certbot:

```bash
sudo certbot --nginx -d onafhankelijksteenwijkerland.nl -d www.onafhankelijksteenwijkerland.nl
sudo certbot renew --dry-run
```

### Stap 12: Automatische SQLite-veilige back-ups instellen

Gebruik **altijd `sqlite3 ... ".backup ..."`** in plaats van een gewone `cp` op een draaiende SQLite-database, zodat een back-up nooit half-geschreven of corrupt kan zijn.

```bash
sudo tee /usr/local/bin/backup-osl.sh << 'EOF'
#!/usr/bin/env bash
set -euo pipefail

BACKUP_ROOT="/var/backups/osl"
STAMP=$(date +"%Y-%m-%d_%H-%M-%S")
DEST="$BACKUP_ROOT/$STAMP"
mkdir -p "$DEST"

# Online consistente SQLite snapshots
sqlite3 /var/lib/osl-data/database.sqlite ".backup '$DEST/database.sqlite'"
sqlite3 /var/lib/osl-data/vault_crm_sensitive.sqlite ".backup '$DEST/vault_crm_sensitive.sqlite'"

# Versleutelingssleutels en env-configuratie meenemen (strikt afgeschermd)
cp -a /etc/osl/website.env "$DEST/website.env"
cp -a /var/lib/osl-data/.vault_master.key* "$DEST/" 2>/dev/null || true

chmod -R 600 "$DEST"
tar -czf "$BACKUP_ROOT/osl-db-$STAMP.tar.gz" -C "$BACKUP_ROOT" "$STAMP"
chmod 600 "$BACKUP_ROOT/osl-db-$STAMP.tar.gz"
rm -rf "$DEST"

# Bewaar 30 dagen lokaal
find "$BACKUP_ROOT" -type f -name "osl-db-*.tar.gz" -mtime +30 -delete
EOF

sudo chmod 700 /usr/local/bin/backup-osl.sh
```

Plan het script dagelijks om 03:00 uur in (`sudo crontab -e`):

```cron
0 3 * * * /usr/local/bin/backup-osl.sh > /dev/null 2>&1
```

> **Tip voor rampenherstel (off-site):** Voeg een versleutelde off-site back-up toe (bijv. via `restic` naar Cloudflare R2 of OVH Object Storage) die zowel `/var/backups/` als `/mnt/data/` synchroniseert.

---

## 4. Deel B — Tweede lokale politieke partij op dezelfde VPS (Multi-Instance)

### Wat is de beste aanpak?

Draai **elke politieke partij als een volledig geïsoleerde instantie** op dezelfde VPS — dus **niet** in één gedeelde database.

**Waarom aparte instanties op dezelfde VPS de beste keuze zijn:**
1. **AVG & privacy (Artikel 9 — politieke voorkeur):** Ledengegevens, donaties, belafspraken, wachtwoorden en encryptiesleutels van Partij A en Partij B blijven fysiek gescheiden in eigen SQLite-databases en eigen AES-256-GCM kluizen.
2. **Eigen identiteit & beheer:** Elke partij krijgt een eigen domein, eigen 2FA-naam in Google Authenticator, eigen SMTP/nieuwsbrief, eigen wachtwoord-herstelmail, eigen uploads en eigen huisstijl.
3. **Geen risico op elkaars downtime:** Een herstart of update van Partij B raakt Partij A niet.
4. **Gezamenlijke beveiligingsupdates:** Met een eigen **Git-fork** (of aparte branch) voor Partij B kunt u updates en bugfixes uit de hoofdrepository eenvoudig binnenhalen via `git merge upstream/main`, terwijl logo's, kleuren en gemeentelijke instellingen van Partij B behouden blijven.

### Overzicht: Partij 1 en Partij 2 naast elkaar op één VPS

| Onderdeel | Partij 1 (bijv. OSL) | Partij 2 (bijv. Partij B) |
| :--- | :--- | :--- |
| **Domeinnaam** | `onafhankelijksteenwijkerland.nl` | `partijb.nl` |
| **Projectmap** | `/var/www/lijst-van-andel` | `/var/www/partij-b` |
| **SQLite + Vault map** | `/var/lib/osl-data` | `/var/lib/partij-b-data` |
| **Uploads (2e schijf)** | `/mnt/data/osl-uploads` | `/mnt/data/partij-b-uploads` |
| **Env-bestand** | `/etc/osl/website.env` | `/etc/partij-b/website.env` |
| **Interne Node-poort** | `PORT=3000` | `PORT=3001` |
| **PM2-procesnaam** | `PM2_APP_NAME=lijst-van-andel` | `PM2_APP_NAME=partij-b` |
| **Nginx server block** | `/etc/nginx/sites-available/lijst-van-andel` | `/etc/nginx/sites-available/partij-b` |

---

### Stap-voor-stap: Partij 2 toevoegen op dezelfde VPS

#### Stap 1: Zelfde gedeelde repository gebruiken (geen aparte fork nodig)

U hoeft voor een tweede lokale politieke partij (zoals **Echt Hoogeveen**) **geen aparte codebase** te onderhouden. Gebruik direct dezelfde hoofdrepository zodat beveiligings- en functie-updates voor alle partijen synchroon blijven lopen:

* **Huisstijl, logo's, kleuren, hero-teksten & hero-foto:** rechtstreeks instelbaar in **Admin Dashboard &rarr; Partij-instellingen**.
* **Contactmail, bezoekadres, donatie-IBAN, Stripe & SMTP:** veilig per partij opgeslagen in de eigen versleutelde kluis (met wachtwoord- en 2FA-bevestiging).
* **Buurtkaart, agendakaart (Leaflet) & raadsinformatiesysteem (iBabs of NotuBiz):** met één klik om te schakelen (inclusief de 32 wijken & dorpen van Gemeente Hoogeveen).
* **Schone start zonder OSL-inhoud:** zet `PARTY_SEED_MODE=blank` in het `.env`-bestand van de nieuwe partij (of gebruik de knop **"Schone start uitvoeren"** onder *Partij-instellingen*). De website start dan volledig schoon met maximaal 1 neutraal start-raadslid (zonder foto) en 1 welkomstbericht.

#### Stap 2: Gescheiden mappen en opslag aanmaken voor Partij 2

```bash
sudo mkdir -p /var/www/partij-b /var/lib/partij-b-data /etc/partij-b /mnt/data/partij-b-uploads
sudo chown -R ubuntu:ubuntu /var/www/partij-b /var/lib/partij-b-data /etc/partij-b /mnt/data/partij-b-uploads
sudo chmod 700 /var/lib/partij-b-data /etc/partij-b

cd /var/www/partij-b
git clone <GIT_URL_VAN_PARTIJ_B> .

mkdir -p /var/www/partij-b/public/uploads /var/www/partij-b/dist/uploads

# Koppel de uploads van Partij 2 ook aan de 2e schijf via mount --bind
echo "/mnt/data/partij-b-uploads /var/www/partij-b/public/uploads none bind,nofail 0 0" | sudo tee -a /etc/fstab
echo "/mnt/data/partij-b-uploads /var/www/partij-b/dist/uploads none bind,nofail 0 0" | sudo tee -a /etc/fstab
sudo systemctl daemon-reload
sudo mount -a
```

#### Stap 3: Eigen configuratiebestand (`/etc/partij-b/website.env`) met eigen domein, 2FA, e-mail & nieuwsbrief

Genereer **volledig nieuwe, unieke cryptografische sleutels** (hergebruik nooit sleutels van Partij 1!):

```bash
echo "JWT_SECRET=$(openssl rand -base64 32)"
echo "CRM_VAULT_ENCRYPTION_KEY=$(openssl rand -hex 32)"
echo "TWO_FACTOR_ENCRYPTION_KEY=$(openssl rand -hex 32)"
```

Maak `/etc/partij-b/website.env` aan:

```bash
cat << 'EOF' | tee /etc/partij-b/website.env > /dev/null
NODE_ENV=production

# 1. UNIEKE POORT & PM2-NAAM (nooit gelijk aan Partij 1!)
PORT=3001
PM2_APP_NAME=partij-b

# 2. EIGEN GESCHEIDEN DATABASES
DATABASE_PATH=/var/lib/partij-b-data/database.sqlite
CRM_VAULT_DATABASE_PATH=/var/lib/partij-b-data/vault_crm_sensitive.sqlite

# 3. EIGEN UNIEKE SLEUTELS
JWT_SECRET=NIEUWE_UNIEKE_JWT_SLEUTEL_VOOR_PARTIJ_B
CRM_VAULT_ENCRYPTION_KEY=NIEUWE_UNIEKE_VAULT_HEX_SLEUTEL_VOOR_PARTIJ_B
TWO_FACTOR_ENCRYPTION_KEY=NIEUWE_UNIEKE_2FA_HEX_SLEUTEL_VOOR_PARTIJ_B

# 4. DOMEIN & LINKS (bepaalt automatisch links in wachtwoord vergeten, nieuwsbrief-afmelden & SSO)
PRIMARY_DOMAIN=partijb.nl
PUBLIC_BASE_URL=https://partijb.nl

# 5. PARTIJ-IDENTITEIT, SCHONE START & GOOGLE AUTHENTICATOR (2FA)
PARTY_SEED_MODE=blank
PARTY_NAME=Echt Hoogeveen
PARTY_SHORT_NAME=EH
MUNICIPALITY_NAME=Hoogeveen
MAP_PRESET=hoogeveen
COUNCIL_PROVIDER=notubiz
PARTY_TAGLINE=Samen sterk voor de gemeente Hoogeveen
PARTY_PORTAL_SUBTITLE=Ledenportaal Echt Hoogeveen
PARTY_CONTACT_EMAIL=info@echthoogeveen.nl
PARTY_ADDRESS=Raadhuisplein 1, 7901 BP Hoogeveen
TWO_FACTOR_ISSUER=Echt Hoogeveen

# 6. EIGEN SMTP-MAILSERVER (voor nieuwsbrieven, wachtwoord vergeten & contactbevestigingen)
SMTP_HOST=mail.partijb.nl
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=info@partijb.nl
SMTP_PASS=SMTP_WACHTWOORD_PARTIJ_B
SMTP_FROM="Lokale Partij Voorbeeld" <info@partijb.nl>
VAPID_SUBJECT=mailto:info@partijb.nl

# 7. EIGEN DOMEINGEBONDEN SLEUTELS (Turnstile & Stripe zijn altijd per domein/partij)
CAPTCHA_PROVIDER=auto
TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=
STRIPE_SECRET_KEY=
STRIPE_PUBLISHABLE_KEY=
STRIPE_WEBHOOK_SECRET=
GEMINI_API_KEY=

# 8. MODULE-SCHAKELAARS
ENABLE_PODCASTS=1
ENABLE_NEWSLETTER=1
ENABLE_SSO_DATAPRODUCTS=1
ENABLE_COUNCIL_AUDIT_LOGS=1
ENABLE_GOOGLE_PREFERRED_SOURCE=1
EOF

chmod 600 /etc/partij-b/website.env
```

> **Wat wordt hiermee automatisch geregeld voor Partij 2?**
> * **2FA Google Authenticator:** De QR-code en app-vermelding gebruiken `TWO_FACTOR_ISSUER` (bijv. *"Lokale Partij Voorbeeld"* in plaats van OSL).
> * **Wachtwoord vergeten:** Zowel de klikbare herstellink (`https://partijb.nl/reset-wachtwoord?token=...`) als de afzender, titel, koptekst en footer gebruiken automatisch `PUBLIC_BASE_URL`, `PRIMARY_DOMAIN`, `PARTY_NAME`, `PARTY_SHORT_NAME`, `PARTY_PORTAL_SUBTITLE`, `PARTY_CONTACT_EMAIL` en `SMTP_FROM`.
> * **Nieuwsbrief & afmelden:** De HTML/tekst-nieuwsbrief, afmeldlink (`https://partijb.nl/nieuwsbrief/afmelden?...`), bevestigingsmail, inline CID-afbeeldingen (`@partijb.nl`) en adresregel gebruiken automatisch de instellingen van Partij 2.
> * **Isolatiebeveiliging:** `server.ts` en `ecosystem.config.cjs` lezen buiten `/var/www/lijst-van-andel` **nooit** per ongeluk `/etc/osl/website.env` in.

#### Stap 4: DNS voor e-mail van Partij 2 (cruciaal tegen spamfilters)

Zorg dat in de DNS van `partijb.nl` niet alleen de `A`-records staan, maar ook de e-mailauthenticatie van hun mailprovider:
* **SPF (TXT op `@`):** autoriseert hun uitgaande `SMTP_HOST` (bijv. `v=spf1 include:_spf.mailprovider.nl ~all`).
* **DKIM (TXT/CNAME):** sleutel van hun mailprovider activeren.
* **DMARC (TXT op `_dmarc`):** bijv. `v=DMARC1; p=quarantine; rua=mailto:info@partijb.nl`.

#### Stap 5: Partij 2 bouwen, starten en eerste admin aanmaken

```bash
cd /var/www/partij-b
npm ci
npm run build

# Start als tweede PM2-proces (poort 3001, naam 'partij-b')
ENV_FILE=/etc/partij-b/website.env pm2 start ecosystem.config.cjs
pm2 save

# Verifieer dat BEIDE partijen draaien op hun eigen poort
pm2 status
curl -fsS http://127.0.0.1:3000/api/health && echo " (Partij 1 OK)"
curl -fsS http://127.0.0.1:3001/api/health && echo " (Partij 2 OK)"
```

Maak daarna het eerste admin-account voor Partij 2 aan met het script uit Deel A (Stap 10), maar geef de paden van Partij 2 mee:
```bash
/tmp/create-admin.sh /var/www/partij-b /etc/partij-b/website.env partij-b
```

#### Stap 6: Eigen Nginx Server Block & SSL voor Partij 2

```bash
sudo tee /etc/nginx/sites-available/partij-b << 'EOF'
server {
    listen 80;
    listen [::]:80;
    server_name partijb.nl www.partijb.nl;

    client_max_body_size 600M;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_comp_level 6;
    gzip_types text/plain text/css text/xml application/json application/javascript application/rss+xml image/svg+xml;

    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    location ^~ /uploads/fractiestukken/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /uploads/ {
        alias /var/www/partij-b/public/uploads/;
        expires 30d;
        add_header Cache-Control "public, max-age=2592000";
        try_files $uri @node_uploads_b;
    }

    location @node_uploads_b {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 120;
    }
}
EOF

sudo ln -sf /etc/nginx/sites-available/partij-b /etc/nginx/sites-enabled/partij-b
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d partijb.nl -d www.partijb.nl
```

*(Vergeet niet ook `/var/lib/partij-b-data` en `/etc/partij-b/website.env` op te nemen in uw dagelijkse back-up!)*

#### Stap 7 (Optioneel): Gezamenlijke evenementen delen via Partner Federatie

Willen beide lokale partijen wél gezamenlijke evenementen/ticketscanners delen zonder elkaars ledenadministratie in te kunnen zien? Voeg dan aan **beide** `.env`-bestanden dezelfde gedeelde `PARTNER_FEDERATION_SECRET` (`openssl rand -hex 32`) en elkaars domein in `PARTNER_SITE_URLS` toe (zie `.env.example`).

---

## 5. Updates uitrollen (Update Workflow)

Maak vóór elke update eerst een back-up (zie stap 12): `sudo /usr/local/bin/backup-osl.sh`. Controleer met `git status` dat er geen lokale wijzigingen in de projectmap staan.

Voor Partij 1:
```bash
cd /var/www/lijst-van-andel
git pull
npm ci
npm run build
ENV_FILE=/etc/osl/website.env pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
curl -fsS http://127.0.0.1:3000/api/health && echo ""
```

Voor Partij 2:
```bash
cd /var/www/partij-b
git pull
npm ci
npm run build
ENV_FILE=/etc/partij-b/website.env pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save
curl -fsS http://127.0.0.1:3001/api/health && echo ""
```

---

## 6. Beheer, Back-up Herstel & Troubleshooting

| Actie | Commando |
| :--- | :--- |
| **Alle draaiende sites bekijken** | `pm2 status` |
| **Logs bekijken (Partij 1 / Partij 2)** | `pm2 logs lijst-van-andel --lines 50` / `pm2 logs partij-b --lines 50` |
| **Schijfruimte controleren** | `df -h / /mnt/data` |
| **Nginx configuratie testen** | `sudo nginx -t` |
| **Nginx foutenlog bekijken** | `sudo tail -f /var/log/nginx/error.log` |
| **Poorten controleren** | `ss -tulpn \| grep -E '3000\|3001'` |

### Back-up herstellen (SQLite + versleutelde kluis)

```bash
pm2 stop lijst-van-andel

mkdir -p /tmp/restore && tar -xzf /var/backups/osl/osl-db-DATUM.tar.gz -C /tmp/restore
cp /tmp/restore/*/database.sqlite /var/lib/osl-data/database.sqlite
cp /tmp/restore/*/vault_crm_sensitive.sqlite /var/lib/osl-data/vault_crm_sensitive.sqlite
chmod 600 /var/lib/osl-data/vault_crm_sensitive.sqlite
rm -rf /tmp/restore

cd /var/www/lijst-van-andel
ENV_FILE=/etc/osl/website.env pm2 startOrReload ecosystem.config.cjs --update-env
```

### Veelvoorkomende problemen

* **502 Bad Gateway:** Het bijbehorende PM2-proces draait niet of luistert op een andere poort dan in Nginx (`proxy_pass`). Controleer `pm2 status`, `pm2 logs <naam>` en `PORT=` in het `.env`-bestand.
* **Wachtwoord-herstel of nieuwsbrief komt niet aan:** Controleer in `pm2 logs` op `[SMTP CONFIG STATUS]` en `[EMAIL DISPATCH]`, en test SPF/DKIM/DMARC van het betreffende domein.
* **2FA-app toont verkeerde partijnaam:** Controleer `TWO_FACTOR_ISSUER` (en `PARTY_NAME`) in `/etc/<partij>/website.env` en herlaad PM2 met `--update-env`.
* **Geen accounts zichtbaar na verhuizen van de kluis:** Zorg dat `CRM_VAULT_DATABASE_PATH` én bijbehorende `CRM_VAULT_ENCRYPTION_KEY` (of `.vault_master.key` in dezelfde map) intact zijn; de applicatie verwijdert nooit automatisch onleesbare records.
