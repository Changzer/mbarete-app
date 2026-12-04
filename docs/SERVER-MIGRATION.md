# Moving off the NAS: the real-server runbook

> Just want to TRY the app on a public VPS first — empty, in SaaS mode,
> no real data at risk? That's docs/VPS-TEST.md. This document is for the
> day the real install moves.

The whole move is: stand the app up empty on the new machine, carry one
backup over, restore, point the domain, done. The backup/restore machinery
(docs/BACKUPS.md) does the heavy lifting — this document is the order of
operations around it.

Time budget: an afternoon. The NAS keeps running until the very last step,
so nothing is lost if any step goes sideways.

## 0. What to buy / prepare

- **A VPS**: 2 vCPU / 4 GB RAM / 40+ GB SSD is comfortable for years of this
  workload. Pick a region near the users (Hong Kong / Singapore work well for
  a Yiwu + South America split). Ubuntu LTS or Debian.
- **A domain** (or subdomain) with DNS you control.
- The **SMTP** credentials already in use, if any.

## 1. Prepare the server

```sh
# as root on the fresh VPS
adduser mbarete && usermod -aG sudo,docker mbarete   # after installing docker
apt update && apt install -y docker.io docker-compose-v2 ufw
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw enable
```

Harden SSH (key-only login, no root):
`/etc/ssh/sshd_config` → `PasswordAuthentication no`, `PermitRootLogin no`.

## 2. Install the app (empty)

Clone the repo, copy `.env.example` to `.env`, and fill it in — **fresh
secrets, not the NAS ones**:

- `AUTH_SECRET`: `openssl rand -base64 32`
- `DB_PASSWORD`: new, strong
- `ADMIN_EMAIL` / `ADMIN_PASSWORD`: unchanged is fine (the restore will bring
  the real accounts anyway)
- `DEPLOY_MODE`: keep `self-hosted` until the SaaS launch decision is made;
  flipping to `saas` later is a `.env` change + restart
- `SIGNUP_CODE`: only when going SaaS — long and unguessable
- `APP_ORIGIN`: `https://app.example.com` (email links build from this)
- SMTP vars as on the NAS
- `BACKUP_DIR`: point at a second disk or leave the volume default for now

`docker compose up -d --build`, then confirm `https://…` is still pending but
`curl localhost:3000` answers. Booting once migrates the schema — required
before restore.

## 3. TLS in front (do not skip)

Caddy is the least-work option — automatic certificates, two lines:

```
# /etc/caddy/Caddyfile
app.example.com {
    # Dossier documents allow 100 MiB per file. Leave room for multipart
    # metadata: 100MB in Caddy is less than the app's 100 * 1024 * 1024 bytes.
    # The dossier route also bounds actual request bytes, including chunked bodies.
    request_body {
        max_size 110MB
    }
    reverse_proxy localhost:3000
}
```

`apt install caddy`, set the DNS A record to the server IP, and Caddy fetches
the certificate on first request. (nginx + certbot works the same if
preferred.) The app already sends HSTS; behind https the session cookie
becomes `Secure` automatically.

**Existing installations:** update the Caddy body limit above and run
`systemctl reload caddy` when deploying the larger-document upload change.
For nginx use `client_max_body_size 110m;` and reload nginx. Check any NAS
reverse proxy or upstream service too: its request limit must allow at least
102 MiB. A lower proxy limit returns 413 before the app can receive the file.
The dossier's dedicated `/api/orders/:id/dossier-document` endpoint accepts
100 MiB files; other receipt/document forms still have their existing limits.
Videos use their separate endpoint and require a proxy limit above
`DOSSIER_VIDEO_MAX_MB` plus multipart overhead if used.

Never publish port 3000 or 5432 to the internet. Postgres already stays
compose-internal, but the compose default DOES publish 3000 on every
interface (the NAS's LAN deployment needs that) — on a public server set
`APP_PORT_BIND=127.0.0.1:3000:3000` in `.env` so only Caddy can reach the
app, and block inbound 3000 in the provider's firewall for good measure.

## 4. Carry the data over

### Automated Tokyo → mainland migration

Run `bash scripts/migrate-vps.sh` **on the mainland VPS**, from the app checkout. The
mainland app must already be installed as in steps 1–3, and both checkouts must
be clean Git working trees. SSH must use a key that can log in to Tokyo; no
passwords or secret values are printed.

```sh
# Rehearse only: this does NOT change the live mainland app, database or uploads.
TOKYO_SSH=mbarete@203.0.113.10 bash /opt/mbarete-app/scripts/migrate-vps.sh

# Final cutover requires a snapshot made while Tokyo stays stopped.
ssh mbarete@203.0.113.10 'cd /opt/mbarete-app && docker compose stop mbarete-app && docker compose run --rm -T mbarete-app npx tsx scripts/backup-now.ts'

# Set the exact name printed by that backup. Tokyo remains stopped throughout.
TOKYO_SSH=mbarete@203.0.113.10 BACKUP_NAME=backup-YYYYMMDD-HHMMSS CUTOVER=1 bash /opt/mbarete-app/scripts/migrate-vps.sh
```

The script will:

1. create a fresh Tokyo snapshot with the existing verified backup tool;
2. copy it with `rsync -aH` and verify `SHA256SUMS` on the mainland;
3. copy Tokyo's exact app commit and restore into an **isolated Compose project**
   with separate database and upload volumes;
4. check the restored app's health and stop that rehearsal without deleting its
   volumes;
5. when `CUTOVER=1`, first back up the live mainland app, restore Tokyo's
   snapshot through a temporary container while the web app is stopped, and
   health-check it. A failed live restore rebuilds the previous code and restores
   the mainland backup instead of leaving a half-migrated installation.

`CUTOVER=1` refuses to run without an explicit frozen `BACKUP_NAME`, and verifies
that Tokyo's web app is actually stopped. This prevents Tokyo writes made after
the snapshot from being silently lost. Restores stage incoming and previous
uploads in the writable data volume rather than renaming a mounted volume.

Useful overrides:

- `PAUSE_SOURCE_FOR_BACKUP=0`: allow Tokyo to keep serving while its snapshot is
  made. The default pauses Tokyo only during backup, copy and checksum, then
  restarts it automatically, so uploads cannot change mid-snapshot.
- `ENV_MODE=source`: copy Tokyo's `.env`; the default keeps the mainland's when
  it exists (and falls back to Tokyo's otherwise). Files travel over SSH and are
  written mode 600.
- `STOP_SOURCE_AFTER_CUTOVER=1`: issue a redundant final stop after mainland is
  healthy. Cutover already requires Tokyo to be stopped; keep it intact as fallback.
- `REHEARSE_PORT=3101`: use another loopback port for the rehearsal.
- `LIVE_HEALTH_URL=http://100.x.x.x:3000/api/health`: use the actual live
  binding when the app is published on a Tailscale or other non-loopback address.
- `CONTAINER_BACKUP_DIR=/app/backups`: where the app container sees its rollback
  snapshots; this is distinct from the host's Docker volume path.
- `BACKUP_NAME=backup-YYYYMMDD-HHMMSS`: reuse a particular complete snapshot
  instead of creating a new one.
- `MIGRATION_STAGE=/var/tmp/my-migration`: change the staging directory.
- `REHEARSE_PROJECT=my-rehearsal`: change the isolated Compose project name.
- `ROLLBACK=0`: do not automatically restore the mainland's pre-cutover backup
  when cutover fails. Leave this at the default `1` unless you have a reason.

The script prints the mainland rollback path. Keep Tokyo and that rollback until
you have signed in and checked catalog photos, an order and a proforma. For a
manual run instead, use the procedure below.

### Manual carry-over

On the NAS, make a fresh snapshot first: admin panel → **Back up now**. Then
copy the newest backup directory across (rsync preserves the hardlinks):

```sh
rsync -aH /volume1/.../backups/backup-YYYYMMDD-HHMMSS/  mbarete@SERVER:/tmp/carry/
```

On the server, restore into the running (still-empty, already-migrated) app:

```sh
docker compose cp /tmp/carry mbarete-app:/tmp/carry
docker compose stop mbarete-app
docker compose run --rm -T mbarete-app npx tsx scripts/restore-backup.ts /tmp/carry
docker compose start mbarete-app
```

Sign in at the domain **with the NAS credentials** — accounts, hashes,
products, orders, photos all came from the snapshot. Spot-check: catalog
renders photos, an order opens, the proforma prints, Settings shows the
company profile.

## 5. Cut over

1. Freeze changes on the NAS (tell the team, or stop its container).
2. If anything changed since step 4's snapshot: Back up now on the NAS again,
   rsync, restore again — restores are idempotent and take minutes.
3. Point everyone at the domain. Keep the NAS container stopped but intact
   for a couple of weeks as a belt-and-braces copy.

## 6. Day-2 on the new server

- **Backups offsite, encrypted**: the app self-backs-up on the server too,
  but the server can die whole, and its backups hold every tenant in plain
  files. Run `scripts/offsite-backup.sh` nightly from cron: it encrypts the
  newest complete backup before it leaves the box and ships it to the NAS
  (full circle: the NAS becomes the offsite copy) or to object storage. The
  setup, the cron line and the restore are in docs/BACKUPS.md § Offsite.
- **Updates**: same auto-update flow as the NAS if installed
  (`scripts/install-auto-update.sh`), or `git pull && docker compose up -d
  --build` by hand after merges.
- **Monitoring the cheap way**: an uptime ping (UptimeRobot or similar) on
  the domain; the platform panel's backup line is the backup monitor.
- Read docs/SECURITY.md — the operator checklist there is the contract this
  runbook assumes.

## Going SaaS later

When the pilot decision lands: set `DEPLOY_MODE=saas` + `SIGNUP_CODE`,
restart, and sign up the operator account (grant it the panel via
`PLATFORM_ADMIN_EMAIL`). The self-hosted company data stays untouched; new
companies arrive through /signup and referral links, metered by their plans.
