# Deploying Strapi to the VPS (cms.hvtdpstainz.at)

Strapi runs as a Node process on `127.0.0.1:1337`, behind nginx on `cms.hvtdpstainz.at`,
with its data in the existing MariaDB server.

> **Before deploying the new website**, work through the checklist in [5b](#5b-migrate-the-club-data-page-by-page) —
> above all the **SMTP mail account** in `~/strapi/.env`. Without it, Hallenturnier registrations are stored, but
> neither the club nor the registrant gets a mail.

## 1. DNS

Create an `A` (and `AAAA`, if used) record `cms.hvtdpstainz.at` pointing to the VPS.

## 2. Database

```sql
-- mariadb -u root -p
CREATE DATABASE strapi_hvtdp CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'strapi_hvtdp'@'localhost' IDENTIFIED BY '<strong password>';
GRANT ALL PRIVILEGES ON strapi_hvtdp.* TO 'strapi_hvtdp'@'localhost';
FLUSH PRIVILEGES;
```

Strapi 5 requires MariaDB >= 10.3 (`mariadb --version`).

## 3. App

Node 22–26 is required (e.g. via nvm for the site user). Install pm2 under that same Node version.

```bash
git clone https://github.com/sjaindl/strapi-cloud-template-blog-49970f95ac.git ~/strapi
cd ~/strapi
cp .env.example .env   # then edit, see below
npm ci
NODE_ENV=production npm run build
```

`.env`. Generate every secret with `openssl rand -base64 32`, and give `APP_KEYS` four comma-separated values:

```
NODE_ENV=production
HOST=127.0.0.1
PORT=1337
PUBLIC_URL=https://cms.hvtdpstainz.at
IS_PROXIED=true
APP_KEYS=<k1>,<k2>,<k3>,<k4>
API_TOKEN_SALT=<secret>
ADMIN_JWT_SECRET=<secret>
TRANSFER_TOKEN_SALT=<secret>
JWT_SECRET=<secret>
ENCRYPTION_KEY=<secret>
DATABASE_CLIENT=mysql
DATABASE_HOST=127.0.0.1
DATABASE_PORT=3306
DATABASE_NAME=strapi_hvtdp
DATABASE_USERNAME=strapi_hvtdp
DATABASE_PASSWORD=<db password>
```

Run it with pm2:

```bash
npm install -g pm2
pm2 start npm --name strapi-hvtdp -- run start
pm2 save
pm2 startup   # run the command it prints
```

## 4. nginx

Proxy straight to Node, **not through Varnish**, so admin/API responses are never cached.
If the server is managed by a hosting panel (e.g. CloudPanel), create the site there as a
Node.js / reverse-proxy site on port 1337 and issue the Let's Encrypt certificate there instead
of hand-editing the vhost.

```nginx
server {
  listen 80;
  listen [::]:80;
  server_name cms.hvtdpstainz.at;
  return 301 https://$host$request_uri;
}

server {
  listen 443 ssl http2;
  listen [::]:443 ssl http2;
  server_name cms.hvtdpstainz.at;

  ssl_certificate     /etc/letsencrypt/live/cms.hvtdpstainz.at/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/cms.hvtdpstainz.at/privkey.pem;

  client_max_body_size 50m;

  location / {
    proxy_pass http://127.0.0.1:1337;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }
}
```

Then open `https://cms.hvtdpstainz.at/admin` and create the first admin user.

## 5. Migrate the news

```bash
cd ~/strapi
curl -s https://www.hvtdpstainz.at/api/getNews.php -o /tmp/news.json
pm2 stop strapi-hvtdp
NODE_ENV=production node scripts/migrate-news.js \
  --source /tmp/news.json \
  --images <webroot>/assets/images \
  --images-url https://www.hvtdpstainz.at/assets/images
pm2 start strapi-hvtdp
```

The script can be re-run safely: news items whose `newsId` already exists are skipped. It also grants the
Public role read access to `news-item`.

Check: `curl 'https://cms.hvtdpstainz.at/api/news-items?pagination[pageSize]=1'` should report
`"total":233` (or the current count).

## 5b. Migrate the club data (page by page)

### Checklist before switching the website to Strapi

- [ ] **Mail account (SMTP) in `~/strapi/.env`** — `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`,
      `REGISTRATION_MAIL_TO` (and optionally `REGISTRATION_MAIL_CC`), then `pm2 restart strapi-hvtdp`. Details under
      "Hallenturnier registration mails" below. **Without it no registration mails are sent** (only logged).
      Test once: register a test team on the website, check both mails arrive, delete the test entry in the admin.
- [ ] `DOCUMENTS_PASSWORD` in `~/strapi/.env` (protected documents, see "Documents" below).
- [ ] `IS_PROXIED=true` in `~/strapi/.env` (rate limits of votes, downloads and registrations see the visitor's IP).
- [ ] **Security, right away (independent of the switch):** delete `<webroot>/api/uploadFile.php` (it accepted any
      file, also scripts, into the web root) and `<webroot>/api/getGoldenShot.php` (it returns email and phone of
      the participants) on the server. The live website does not use either (the Golden Shot pages are switched off).
- [ ] New Strapi version deployed (`git pull`, `npm ci`, `npm run build`, `pm2 restart strapi-hvtdp`).
- [ ] If the club area was already migrated with an older Strapi version: run `club` again after deploying this one
      (the player field `status` was renamed to `squad` because the admin could not show it, and the member lists
      got their "Stand" dates on the team page).
- [ ] Areas migrated in this order: `announcement club fanshop documents championship videos championship-history former-players gallery pages news-categories goldenshot events legal`.
- [ ] **Legal pages:** after `legal`, check "Rechtliches" in the admin (the drafts are complete, no `[[…]]` placeholders left;
      the website would highlight any new placeholders). Have the texts
      reviewed — they are drafts, not legal advice.
- [ ] `videos` run once more **right before** deploying the website (current vote counts), never again afterwards.
- [ ] Postman collection (production environment) passes, then deploy the website.
- [ ] After the switch: clean up the web server and switch the chatbot, see "After the switch" below.

The remaining website data moves from the PHP endpoints to Strapi one area at a time. Every area has a
script in `scripts/migrate-<area>.js` (shared helpers: `scripts/lib/migrate-utils.js`). Each script:

- reads a JSON export of the legacy PHP endpoint(s),
- uploads referenced images to the media library (once; files are named after their legacy path, e.g.
  `gallery_boccia_2026_01.jpg` for `gallery/boccia_2026/01.jpg`, and reused on re-runs),
- creates or updates the entries (safe to re-run) and grants the Public role read access.

Deploy the new content types first (pull, `npm run build`, `pm2 restart strapi-hvtdp`), then run the
migration script from the website repo (`hvtdp/scripts/migrate-to-strapi.sh`, copy it to the VPS if the
website repo is not checked out there). It downloads the PHP JSON, checks it, stops `strapi-hvtdp` (pm2),
runs the selected areas in production mode and always starts the server again — also when a step fails:

```bash
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images announcement
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images club   # ~160 images
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images fanshop
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images --documents <webroot>/assets/documents documents
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images championship   # after club (players)
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images videos   # after club + championship
./migrate-to-strapi.sh --strapi-dir ~/strapi championship-history   # seasons 2014-2015 to 2020-2021, after videos
./migrate-to-strapi.sh --strapi-dir ~/strapi former-players   # page "Ehemalige Spieler", after championship-history
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images gallery   # ~2,900 photos, see below
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images --videos <webroot>/assets/videos pages   # after gallery
./migrate-to-strapi.sh --strapi-dir ~/strapi news-categories   # after championship + videos
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images goldenshot
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images events
./migrate-to-strapi.sh --strapi-dir ~/strapi --images <webroot>/assets/images   # all areas
./migrate-to-strapi.sh --list                                                   # available areas
```

**Documents:** protected documents (minutes, statutes) are only delivered by
`POST /api/documents/:documentId/download` with the members' password. Before migrating the documents, add
it to `~/strapi/.env` (the same password as `$docpass` in the PHP `constants.php`) and restart:

```bash
echo 'DOCUMENTS_PASSWORD=<members password>' >> ~/strapi/.env
pm2 restart strapi-hvtdp
```

Without it, protected documents cannot be downloaded (the endpoint answers 500 and logs an error). After the
website uses Strapi for documents, `checkPasswordValid.php` is no longer needed.

**Admin titles:** matches, videos, voting options, votings, players, standings and scorers have a computed,
read-only field "Titel" (`adminTitle`, not in the public API) that the admin shows in relations and the
relation picker (e.g. "2026/27 · 2. Runde · HV TDP Stainz – STT Pichler 3:3 (12.09.2026)"). It is updated on
every save (also of related entries) and filled in for entries without one when Strapi starts
(`src/admin-titles.js`).

**Gallery:** the first `gallery` run uploads about 2,900 photos (1.2 GB) and lets Strapi create 4 sizes of
each; plan for a longer run (about 8 minutes on a laptop, likely longer on the VPS) and about 1 GB more disk in
`~/strapi/public/uploads`. The photos land in media library folders "Galerie/<year>/<album>". Albums whose
photo files are missing are skipped and listed at the end (3 albums from 2022/2023 have no files anywhere: Kleinfeldturnier Stainz 2022, Straßenstockturnier ESV Zeierling 2023, 2. Vereinswandertag 2023);
copy the originals into `<webroot>/assets/images/<legacy folder>` and re-run `gallery` to add them. Old album
links (`/gallery/<year>/<slug>`) keep working, the slugs are the same.

**Pages (Hallenturnier, Advent):** `pages` fills the Hallenturnier entry (link to last year's album, so run
it after `gallery`) and uploads the Advent calendars 2021/2023 (48 posters, 48 videos, about 410 MB) into
media folders "Adventkalender/<year>". Every year: update the single type "Hallenturnier" (title, date,
deadline, fee, reference, album link; the registration closes automatically after the deadline or when
"Anmeldung offen" is switched off) and, for a new calendar, create an "Adventkalender" entry with 24 doors.

**Hallenturnier registration mails:** the form posts to `POST /api/hallenturnier-registrations/register`. Strapi
stores the registration (admin: "Hallenturnier-Anmeldung") and sends one mail to the club and a confirmation
with date, place, fee and bank details to the registrant. Add the SMTP account to `~/strapi/.env` and restart
(for GMX: `mail.gmx.net`, port 587, the full address as user):

```bash
cat >> ~/strapi/.env <<'ENV'
SMTP_HOST=mail.gmx.net
SMTP_PORT=587
SMTP_USER=hvtdpstainz@gmx.at
SMTP_PASS=<password>
MAIL_FROM=HV TDP Stainz <hvtdpstainz@gmx.at>
REGISTRATION_MAIL_TO=hvtdpstainz@gmx.at
REGISTRATION_MAIL_CC=<optional copy, e.g. your own address>
ENV
pm2 restart strapi-hvtdp
```

Without `SMTP_HOST` registrations are still stored, but the mails are only written to the log
(`pm2 logs strapi-hvtdp`). GMX may require enabling "POP3/IMAP/SMTP access" in the mailbox settings first.
`postHallenturnier.php` is no longer used by the website.

**News categories:** `news-categories` gives every news item a category (Spielbericht, Turnier, Veranstaltung,
Vereinsleben) from its title and links match reports to their match (about 60 of 109; reports without teams in
the title, e.g. "Verdienter Heimsieg!", are listed for linking in the admin). It only fills in what is missing, so
categories and links changed in the admin are kept; `node scripts/migrate-news-categories.js --force true`
recomputes everything. New news: pick the category (and for a match report the match) in the admin.

**Torschuss Challenge (Golden Shot):** `goldenshot` creates the page (switched off, the 2026 edition is over) and
the 2026 voting with its 16 participants and votes (no contact data). For a new edition: create a voting of type
"Torschuss Challenge" (year, optional "Voting endet"), link it in the single type "Torschuss Challenge", update the
texts, switch on "aktiv" and "Anmeldung offen". Registrations (`POST /api/golden-shot-registrations/register`, with
an optional photo) are stored with their contact data in "Torschuss-Challenge-Anmeldung", appear as voting options
(name + photo) right away and trigger the same two mails as the Hallenturnier (SMTP setup above). Switch "open" on
the voting once the registration phase is over. The page is `/#/torschusschallenge`.

**Events (Bocciaturnier, Kleinfeldturnier, Big Darts, Entenrennen):** `events` creates one "Veranstaltung" per event
(switched off; their last editions are over). For the next edition: update title, date, time, place, fee or price,
reference and texts, switch on "aktiv" and "Anmeldung offen" — the page `/#/<slug>` (`bocciaturnier`,
`kleinfeldturnier`, `bigdarts`, `entenrennen`) then shows the form. Form type "team" asks for a team name (phone
optional unless "Telefon verpflichtend"), "order" (Entenrennen) for address, phone and quantity and computes the
amount (quantity × price; bundle prices like "4er Kombi" are not modelled). Registrations are stored in
"Veranstaltungs-Anmeldung" and trigger the club mail and the confirmation (with amount and bank details). A new
event needs an entry plus one route line in the website (`app-routing/routes.ts`). The old scripts
`postDuckrun.php`, `postBigDarts.php`, `postKleinfeldturnier.php` are no longer used.

**Team logos & older seasons:** the opponents' logos ("Mannschaft") are imported from a folder of logo files:
copy it to the VPS and run `node scripts/import-team-logos.js --images <logo folder>` (safe to re-run; the
aliases in the script map the spellings used in standings and matches). Then run the area
`championship-history` (after `videos`): it adds the seasons 2014-2015 to 2020-2021 from
`scripts/data/championship-history.json` (extracted from the club's spreadsheet) and fills in the scores of the
matches the video migration created. The area `former-players` then turns the season scorers without a
player into former players (status "Ehemalig", page "Ehemalige Spieler") and fills empty years and goals of
former players from their season scorers; values set in the admin are kept.

**Videos & voting:** the goal videos are attached to the championship matches, so run `videos` after `club`
and `championship` (it creates matches for older seasons and events, and fills in missing match dates).
Votes are cast via `POST /api/poll-options/:documentId/vote` (open votings only, at most 5 votes per IP and
voting per hour; `IS_PROXIED=true` is needed so the limit sees the visitor's IP, not nginx). The vote counts
are only visible in the admin. Until the new website is deployed, votes still go to the PHP endpoints: run
`videos` once more right before deploying the website, and **never again afterwards** — a re-run resets the
vote counts to the PHP numbers.

Check the area's endpoint (e.g. `curl https://cms.hvtdpstainz.at/api/announcement`) before deploying the
website build that uses it — or run the area's folder of the Postman collection in the website repo
(`hvtdp/postman/`) with the `HV TDP CMS – production` environment (every request has tests for status and response shape). Further
areas are added here and to the collection as they are migrated.

Disk space: the images are about 1.5 GB; Strapi additionally stores thumbnail/small/medium/large
versions (configured in `config/plugins.js`), so plan for roughly 3 GB in `public/uploads`.

## 5c. After the switch: clean up the web server

Once the new website runs on Strapi (and the Postman collection passes against production), remove what Strapi
replaced. The website repo no longer contains these files, but uploading `dist/hvtdp/` does not delete anything on
the server.

**PHP scripts** in `<webroot>/api/` that the website no longer calls:

```
checkPasswordValid.php getActiveMembership.php getDocuments.php getGames_v1.php getGoalOfTheSeason.php
getKidsMembership.php getMatchInfo.php getNews.php getPlayerOfTheSeason.php getPlayers.php getSeasons.php
getStandings.php getSupportMembership.php getTicker.php postGoalOfTheSeasonVote.php postGoldenShot.php
postGoldenShotVote.php postHallenturnier.php postJubilaeum.php postPlayerOfTheSeasonVote.php
postDuckrun.php postBigDarts.php postKleinfeldturnier.php
```

Still needed: `getSurvey.php`, `getVisitCount.php`, `getAnalyticsData.php`, `constants.php` (+ composer files).
The nine former chatbot sources `getActivePlayers.php getSquadPlayers.php getChefs.php getDonations.php getGames.php
getItems.php getPappfans.php getScorers.php getPhotos.php` go once the chatbot reads Strapi
([5d](#5d-chatbot-flowise--qdrant-in-docker), step 6).

**Media folders** in `<webroot>/assets/` that now live in the Strapi media library: `images/gallery`,
`images/news`, `images/team`, `images/vorstand`, `images/matchballspende`, `images/pappfan`, `images/fanshop`,
`images/advent`, `images/goldenshot`, `videos/advent`, `documents`, and the images `hallenturnier_2027.jpg`,
`torschusschallenge.jpeg`, `goldenshot_voting_2026_result.jpeg`, `boccia_2026.jpeg`, `turnier_2023.jpeg`, `bigdarts.jpg`,
`duckrun_2025.jpeg`. Keep a backup until you are sure nothing links to
them from outside (old Facebook posts may link to `assets/documents/*.pdf`).

**Chatbot (Flowise, `/flowise`):** its tools read the nine PHP scripts above with `?llm=true`, whose MySQL data is
no longer updated — switched to Strapi in [5d](#5d-chatbot-flowise--qdrant-in-docker).

## 5d. Chatbot: Flowise + Qdrant in Docker

The HV TDP Assistant (`/flowise`, embedded by the website's `src/assets/js/chatbot.js`) is a Flowise chatflow with a
Qdrant vector store and tools that fetch club data. Flowise used to run as the systemd service `flowise`, Qdrant in
Qdrant Cloud, the tools read PHP scripts. Now both run in one Docker Compose project in `/opt/chatbot`
([`deploy/chatbot/`](deploy/chatbot/)), bound to `127.0.0.1` only, and the tools read Strapi. All steps as root;
n8n's containers are not touched. The website and the chatflow id stay the same.

**Flowise UI:** `https://flowise.hvtdpstainz.at` (CloudPanel reverse-proxy site → `127.0.0.1:3001`, Let's Encrypt,
Flowise's own login). Not `www.hvtdpstainz.at/flowise/` — the UI loads `/assets/…` from absolute paths and stays blank
there; that path only serves the API for the website's chat widget. Without the subdomain:
`ssh -N -L 3001:127.0.0.1:3001 root@<server>` and `http://localhost:3001`.

**1. Note what is there** (nothing changes yet):

```bash
systemctl cat flowise              # ExecStart, User, Environment= / EnvironmentFile= → the data folder and variables
flowise --version                  # or: npm ls -g flowise  → FLOWISE_VERSION
ls -la ~<flowise user>/.flowise    # database.sqlite, encryption.key, storage/, logs/ (or the paths from the unit)
grep -rn -A5 'flowise' /etc/nginx/sites-enabled/   # the port /flowise is proxied to → PORT
```

In the Flowise UI note the chatflow's Qdrant node (collection name, credential), the embeddings node (model) and the
tool nodes that call the PHP scripts. Then the Qdrant Cloud cluster (URL and API key from the Qdrant Cloud console):

```bash
CLOUD=https://<cluster>.cloud.qdrant.io:6333; CKEY=<cloud api key>; C=<collection>
curl -s -H "api-key: $CKEY" $CLOUD/                    # "version" → QDRANT_VERSION (with a leading v)
curl -s -H "api-key: $CKEY" $CLOUD/collections/$C      # points_count, vectors config — compare after step 4
```

**2. Prepare `/opt/chatbot`** (Flowise keeps running):

```bash
mkdir -p /opt/chatbot/qdrant /opt/chatbot/qdrant-snapshots ~/backups/chatbot
cp /home/hvtdp-cms/strapi/deploy/chatbot/docker-compose.yml /opt/chatbot/   # after git pull in ~/strapi
cp /home/hvtdp-cms/strapi/deploy/chatbot/.env.example /opt/chatbot/.env
chmod 600 /opt/chatbot/.env    # versions, PORT, QDRANT_API_KEY (openssl rand -hex 32), the unit's variables
cd /opt/chatbot && docker compose config -q && docker compose pull
docker run --rm --entrypoint id flowiseai/flowise:<FLOWISE_VERSION>   # uid=0 → /root/.flowise mount is right
```

Snapshot the Qdrant Cloud collection and download it (it doubles as the Qdrant backup — the collection is static):

```bash
SNAP=$(curl -s -X POST -H "api-key: $CKEY" $CLOUD/collections/$C/snapshots | python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["name"])')
curl -s -H "api-key: $CKEY" -o ~/backups/chatbot/$SNAP $CLOUD/collections/$C/snapshots/$SNAP
```

**3. Switch Flowise** (a few minutes of chatbot downtime):

```bash
systemctl stop flowise
tar czf ~/backups/chatbot/flowise-systemd_$(date +%F).tgz -C ~<flowise user> .flowise
cp -a ~<flowise user>/.flowise /opt/chatbot/flowise && chown -R root:root /opt/chatbot/flowise
cd /opt/chatbot && docker compose up -d
docker compose ps; docker compose logs -f flowise    # healthy, no migration errors
```

Check the UI (see above): chatflows are there and the credentials open (Flowise decrypts them with
`encryption.key` — if they fail, the key or `SECRETKEY_PATH` did not come along). If anything is wrong:
`docker compose stop flowise && systemctl start flowise`.

**4. Restore the collection and rewire the chatflow:**

```bash
KEY=<QDRANT_API_KEY>
curl -s -X POST -H "api-key: $KEY" -F snapshot=@$HOME/backups/chatbot/$SNAP \
  "http://127.0.0.1:6333/collections/$C/snapshots/upload?priority=snapshot"
curl -s -H "api-key: $KEY" http://127.0.0.1:6333/collections/$C   # same points_count and vectors as in step 1
```

A new credential *Qdrant API* "Qdrant local" with `QDRANT_API_KEY`. The chatbot's retriever reads through the
**Document Store** "HV TDP Store" (not the Qdrant node on the canvas), so change its vector store config: server URL
`http://qdrant:6333` (no `/dashboard` suffix), same collection, the new credential — save the config, **don't
upsert**: without a record manager every upsert adds all chunks again (the Cloud collection `hvtdp-flowise` held each
chunk six times; the clean `hvtdp-flowise-localhost` snapshot was restored under both names).

**Embeddings: local Ollama.** Questions and chunks are embedded by `bge-m3` (multilingual, 1024 dimensions) in the
`ollama` container — free and without a third party (the OpenAI embeddings ran out of credits). Pull the model once:
`docker compose exec ollama ollama pull bge-m3`. The first call after a restart loads it (~40 s), then it stays loaded;
a chunk takes ~1.5 s on the two vCPUs. In the Document Store: embeddings *Ollama Embeddings*, base URL
`http://ollama:11434`, model `bge-m3`; vector store collection `hvtdp-chatbot` with dimension 1024; record manager
*SQLite Record Manager* (namespace `hvtdp-chatbot`, cleanup `full`, source key `source`), then **Upsert All Chunks**
(~20 min for the ~620 chunks; through nginx the request ends with a 504 after 900 s, Flowise finishes anyway). With the
record manager a later upsert only embeds new or changed chunks and removes deleted ones — without it, every upsert
adds all chunks again. Vectors of different models don't mix: changing the model means a new collection and a full
upsert.

**News loader:** the store's loader "News (Strapi)" is a *Custom Document Loader* that reads all `news-items` from
Strapi (page by page), drops images, links and HTML, and makes chunks of at most ~1500 characters, each starting with
title, date and category; `metadata.source` is the news link (`https://www.hvtdpstainz.at/#/news/<newsId>`). After new
news: open the loader → *Process*, then *Upsert All Chunks* (only the new news are embedded).

**5. Tools, model and limits.** The tools read `GET /api/chatbot/:topic` ([`src/api/chatbot`](src/api/chatbot/), public,
no content type): compact plain text, one line per entry, about a tenth of the tokens of the REST API's JSON (all ten
topics together ~15k characters instead of ~140k). Topics: `spieler` (all players with status, position, games, goals,
years), `vorstand`, `mitglieder`, `spenden`, `pappfans`, `fanshop`, `veranstaltungen`, and per season `tabelle`,
`torschuetzen`, `spiele` (with goal scorers) — `?saison=2025-2026` or `2025/26`, default the newest season with
entries, `alle` for every season; the first line lists the available seasons. Answers are cached for 60 s. Deploying a
change: `git pull` in `~/strapi` as `hvtdp-cms`, `pm2 restart strapi-hvtdp` (no admin build needed).

In the chatflow "HV TDP Tooling Chat" each topic is one *Requests Get* tool
(`https://cms.hvtdpstainz.at/api/chatbot/<topic>`); `tabelle`, `torschuetzen` and `spiele` have a query params schema
with `saison`, so the model asks for one season instead of all. Keep tool descriptions short — they are sent with every
LLM call. Vote counts are private in Strapi, so there are no poll tools (the winners are in the news).

Cost settings (the bot is public, every question costs money):

- Model `anthropic/claude-haiku-5.5` via OpenRouter ($0.10 / $0.50 per 1M tokens), no `temperature` (Haiku 5.5
  rejects non-default sampling values), `maxTokens` 1024.
- Tool Agent `maxIterations` 3, buffer memory `k` 3; the system message asks for concise answers, only the tools
  needed, and `saison` for matches/table/scorers.
- Rate limit in the chatflow's configuration: 10 messages per 60 s, per visitor IP. Needs `TRUST_PROXY=1` in
  `/opt/chatbot/.env` (only nginx in front) — with Flowise's default every client could fake its IP in
  `X-Forwarded-For` and bypass the limit.
- **OpenRouter:** a monthly credit limit on the API key Flowise uses; *Activity* shows tokens and cost per request.
- **LangSmith** (chatflow → Analyse Chatflow, project "HVTDP Flowise"): traces of every LLM call with token counts and
  tool outputs — the place to see why a question was expensive.

Save the chatflow and test in its chat and on the website: "Wann wurde der HV TDP gegründet?" (vector store, sources
shown), "Wer ist im Kader?", "Wer hat zuletzt einen Matchball gespendet?", "Wer war 2025/26 Torschützenkönig?".

**6. Clean up** (after a few days without problems):

```bash
systemctl disable flowise && rm /etc/systemd/system/flowise.service && systemctl daemon-reload   # path from systemctl cat
npm rm -g flowise                       # with the Node version the unit used
rm -r ~<flowise user>/.flowise          # the tar from step 3 stays in ~/backups/chatbot
ss -tlnp | grep -E ':(3001|6333)\b'     # only 127.0.0.1
```

Delete the nine PHP scripts (5c) in `<webroot>/api/`, then the Qdrant Cloud cluster and its API key
(`/root/.qdrant-cloud`), and the old collections in the local Qdrant (`curl -X DELETE -H "api-key: $KEY"
http://127.0.0.1:6333/collections/<name>`). `location /flowise/` in the www vhost proxies straight to
`http://127.0.0.1:3001/` (`proxy_http_version 1.1`, `Host $host`); the hand-made vhost `srv1155148.hstgr.cloud`
(phpMyAdmin only) answers 404 on `/`. CloudPanel keeps each site's vhost in its database
(`/home/clp/htdocs/app/data/db.sq3`, table `site`, with CRLF line endings) — edit vhosts in CloudPanel, or change the
file and the database together, otherwise the next save in CloudPanel brings the old block back.

Done on 2026-12-05: systemd unit and `/opt/flowise` removed, the nine PHP scripts deleted (copy in
`/root/backups/chatbot/php-chatbot-sources_*.tgz`), old collections and the unused second "HV TDP Store" deleted.

A changed `QDRANT_API_KEY` in `.env` takes effect only with `docker compose up -d qdrant` (the container reads it at
start); the Flowise credential "Qdrant API" must hold the same value.

**Updates:** set the new `FLOWISE_VERSION` / `QDRANT_VERSION` / `OLLAMA_VERSION` in `.env` (read the release notes — Flowise migrates its
database on start, so back up `flowise/` first), then `docker compose pull && docker compose up -d`.

## 5e. Turnierplaner (spielplan. / spielplan-admin.hvtdpstainz.at)

Content types `tournament`, `tournament-team`, `-stage`, `-group`, `-match` (components under `tournament.*`), rules
in `src/utils/tournament` (unit tests: `npm test`). The website app is built in the hvtdp repo (`projects/turnier`).
A KO stage plays the places in `placements` (e.g. `[3, 5, 7]`; the final always) and reaches the lower ones per
`placementMode`: `bracket` (the losers of a round play a placement round of their own) or `ranked` (they are ranked
by their defeat, source `rankedLoser`, and play 1. against 2. …). They replace the old `thirdPlace`/`placeUntil`.
Every place listed must get a game of its own, otherwise the draw can't be confirmed. In the admin's KO changes all
placement games of a round count as one round, so teams can be swapped between e.g. Platz 5 and Platz 7.
`tournament.plannedTeams` (optional) is the team count the admin planned the format for: the admin's format step
offers its systems with it while registrations are still missing; the draw always uses the entered teams.

**Strapi**

1. Deploy the Strapi version as usual (`git pull`, `npm ci`, `npm run build`, `pm2 restart strapi-hvtdp`); the
   tables are created on start.
2. Permissions: `scripts/migrate-to-strapi.sh tournament` from the hvtdp repo (or
   `NODE_ENV=production node scripts/migrate-tournament.js` with pm2 stopped). It grants the Public role
   `find`/`findOne` on tournaments and creates the role **Turnier-Admin** with all tournament actions and the role
   **Kantine** (only the Kantinenwertung: drinks, bookings, storno). Safe to re-run; run it again after new tournament
   actions are added. (Admin app: `overview` was added for the tournament list; the Kantinenwertung added
   `canteenOverview`, `canteen`, `canteenBook`, `canteenStorno` and the `tournament-drink` actions; the KO changes after
   the draw added `knockoutSwap`, `knockoutSlot`, `knockoutReset`; the Zwischenrunde changes added `groupSwap`,
   `groupPlace`, `groupReset`; swapping two matches in the Spielplan added `matchSwap`.)
3. CORS: if `.env` sets `CORS_ORIGINS`, add `https://spielplan.hvtdpstainz.at,https://spielplan-admin.hvtdpstainz.at`
   (the defaults in `config/middlewares.js` already contain them), then restart.
4. Admin accounts: Strapi admin → Content Manager → User → *Create new entry*: username, e-mail, password,
   **confirmed** on, role **Turnier-Admin**. They log in on spielplan-admin.hvtdpstainz.at, not in the Strapi admin.
   Canteen staff get the role **Kantine** instead: after login they only see the Kantinenwertung of the tournaments
   that have it switched on (Basisdaten → Kantinenwertung).
5. Datenschutz: the draft in `scripts/migrate-legal.js` covers the Turnierplaner (section "Turnierplaner", the two
   subdomains under hosting, its local storage, YouTube livestreams). If the page was not edited in the admin since
   the last run: `NODE_ENV=production node scripts/migrate-legal.js --force true` with pm2 stopped (this also rewrites
   the Impressum from its draft and the board). Otherwise copy those passages into "Rechtliches" → Datenschutz by hand.

**Club website.** The Hallenturnier and event pages show a button to the tournament ("Live-Spielplan" while it runs,
"Ergebnisse" up to 30 days after it): an event page finds the tournaments linked to its club event (*Veranstaltung* in
the admin's Basisdaten), the Hallenturnier page those whose slug starts with `hallenturnier`. Drafts never get a
button. "Turnierplaner" is also in the club site's menu (Mehr → Verein) and footer.

**Live stream (SSE).** `GET /api/tournaments/:slug/stream` stays open and sends `event: update` after every change
plus a comment every 20 s. The response header `X-Accel-Buffering: no` switches off nginx buffering, and the
heartbeat keeps it below nginx's default `proxy_read_timeout` (60 s), so the cms vhost needs no change. Strapi has to
run as **one** process (pm2 fork mode, as now): the change notifications are in memory. Check:

```bash
curl -N https://cms.hvtdpstainz.at/api/tournaments/<slug>/stream   # prints "event: update" right away, ": ping" every 20 s
```

**Websites.** DNS: A/AAAA records for `spielplan` and `spielplan-admin` (same IPs as `www`). In CloudPanel create a
static site `spielplan.hvtdpstainz.at` and add `spielplan-admin.hvtdpstainz.at` as a second domain of it (or a second
static site with the same files), issue Let's Encrypt for both, and upload the contents of
`dist/turnier/browser/` into the document root. The app uses hash routing, so no rewrite rules are needed; it shows
the admin only on the `spielplan-admin` host.

## 5f. Termine (calendar on the home page)

The home page shows a calendar of the club's dates. `GET /api/calendar` (public route, `src/api/calendar`, merge
rules in `src/utils/calendar.js`, unit tests: `npm test`) collects them from three months back on: matches, active
*Veranstaltungen* (club events), the Hallenturnier and the Turnierplaner's tournaments (not drafts). A date that
several types describe appears once (e.g. a tournament of a club event on the same day). Everything else goes into
the content type **Termin** (title, date, optional time, end date, place, text, link such as `/membership` or a full
URL, category *Ausflug* or *Sonstiges*). It needs no Public permission: only the calendar route reads it.
Birthdays come from the players: the private field *Geburtstag* of Kader and Aktiv players adds a yearly all-day
entry "Geburtstag <Vorname> <Nachname>" (never the year; the field stays out of the public players API). The website picks an
icon per entry (ball, trophy, cake, party popper for *Ausflug*).
The single type **Kalender** switches the widget off (`active`; without an entry it is on): the route then returns
an empty list, and the website hides the widget.

1. Deploy the Strapi version as usual (`git pull`, `npm ci`, `npm run build`, `pm2 restart strapi-hvtdp`); the
   `termine` table and the new columns (`players.birthday`, `termine.category`) are created on start.
2. Check: `curl https://cms.hvtdpstainz.at/api/calendar` returns a JSON array (cached for a minute).
3. Then deploy the website.

## 6. Backups

`scripts/backup.sh` backs up the database (`mysqldump`, credentials from `.env`) to `~/backups/db/` and takes a
snapshot of `public/uploads` to `~/backups/uploads/<date>/`. Unchanged files are hard links to the previous
snapshot, so a day only costs the new uploads. It keeps 14 days (`KEEP_DAYS`) and leaves other files in
`~/backups` alone. Needs `rsync` (`apt install rsync`).

Set it up once as the Strapi user (`crontab -e`), nightly at 03:30:

```
30 3 * * * /home/hvtdp-cms/strapi/scripts/backup.sh >> /home/hvtdp-cms/backups/backup.log 2>&1
```

Test it with `~/strapi/scripts/backup.sh` and check `~/backups/backup.log` now and then (`ERROR` lines).

The backups are on the same disk as Strapi. Copy one off the server from time to time, e.g. from your own machine:
`rsync -a <user>@<server>:backups/ ./hvtdp-backups/`.

Restore:

```bash
pm2 stop strapi-hvtdp
gunzip -c ~/backups/db/strapi_<date>.sql.gz | mysql -u strapi_hvtdp -p strapi_hvtdp
rsync -a --delete ~/backups/uploads/<date>/ ~/strapi/public/uploads/
pm2 start strapi-hvtdp
```

**Chatbot** ([5d](#5d-chatbot-flowise--qdrant-in-docker)): the Qdrant collection is static, its backup is the snapshot
in root's `~/backups/chatbot/`. Flowise (chatflows, credentials, `encryption.key`, chat history) lives in
`/opt/chatbot/flowise`; back it up nightly as root (`crontab -e`):

```
0 4 * * * tar czf /root/backups/chatbot/flowise_$(date +\%F).tgz -C /opt/chatbot flowise && find /root/backups/chatbot -name 'flowise_*.tgz' -mtime +14 -delete
```

Restore: `docker compose stop flowise`, replace `/opt/chatbot/flowise` with the tar's content, `docker compose start flowise`.
After a change to the Qdrant collection (new documents upserted in Flowise), take a new snapshot:
`curl -X POST -H "api-key: $KEY" http://127.0.0.1:6333/collections/<collection>/snapshots` (lands in
`/opt/chatbot/qdrant-snapshots/<collection>/`).

## 7. MCP server (AI access, e.g. Claude Code)

Strapi's built-in MCP server (`POST /mcp`) lets an AI client read and edit content with an **admin token**. It is off
by default; switch it on only while it is needed:

```bash
echo 'MCP_ENABLED=true' >> ~/strapi/.env      # off again: MCP_ENABLED=false
pm2 restart strapi-hvtdp --update-env
```

Without a token `POST https://cms.hvtdpstainz.at/mcp` answers 401 when it is on.

Admin → Settings → **Admin tokens** → a token per client, with a short expiry and only the permissions the task needs
(e.g. Spieler: read + update). The client only sees tools the token allows. Add it to Claude Code in a terminal (the
token must not end up in a chat):

```bash
claude mcp add strapi-mcp --transport http https://cms.hvtdpstainz.at/mcp -H "Authorization: Bearer <TOKEN>"
```

Afterwards revoke the token in the admin and, if it is no longer needed, turn the server off again. Changes made
through MCP show up in the audit log with `origin: "mcp"`.
