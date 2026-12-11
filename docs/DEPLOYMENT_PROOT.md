# Ubuntu 22.04 PRoot Deployment

This deployment intentionally avoids systemd. Commands assume the project lives in a user-owned directory such as `~/sc-build-pro`; adjust the path to the actual checkout.

## OS prerequisites

```bash
sudo apt-get update
sudo apt-get install -y git curl unzip zip xz-utils ca-certificates build-essential python3 openjdk-17-jdk
```

Inside Termux Ubuntu PRoot, `sudo` may be unnecessary or unavailable; use the package manager as the account with package-install permission. Node.js must be Node 20.x (minimum 20.3):

```bash
node --version
npm --version
```

If `node --version` is below 20.3 or is an incompatible Termux-host binary instead of the Ubuntu PRoot binary, install a Node 20 build for the PRoot environment before continuing.

## Install and configure

```bash
cd ~/sc-build-pro
cp .env.example .env
nano .env
chmod 600 .env
```

Set separate secrets:

```bash
openssl rand -base64 48
openssl rand -base64 48
openssl rand -base64 48
```

Put them into `SESSION_SECRET`, `JWT_SECRET` and `LICENSE_SIGNING_SECRET`; configure `BOOTSTRAP_ADMIN_USERNAME` and a strong `BOOTSTRAP_ADMIN_PASSWORD`. Keep the app bound to `127.0.0.1`. Do not upload `.env` to GitHub or Telegram.

Install/check:

```bash
npm ci
npm run check
bash install_flutter.sh
flutter doctor -v
```

The Flutter bootstrap installs SDK components and pauses for Android license acceptance. Inspect Flutter doctor and confirm enough free disk before attempting an actual build.

## Process supervision without systemd

Start PM2 from a persistent PRoot/Termux session:

```bash
npm install --global pm2
pm2 start ecosystem.config.js
pm2 status
pm2 save
```

View logs:

```bash
pm2 logs sc-build-pro-web
pm2 logs sc-build-pro-worker
```

Restart dashboard only (does not restart the build worker):

```bash
pm2 restart sc-build-pro-web
```

Graceful worker restart:

```bash
pm2 restart sc-build-pro-worker
```

PM2 is not a system service by itself. Do not rely on `pm2 startup` inside a PRoot without a working init system. Use `tmux`, a persistent shell session, Termux:Boot for a user-controlled launch script, or a supervisor known to work in your environment. Android may still stop background processes; avoid battery optimization for Termux, keep the device powered, and monitor storage/temperature.

Alternative foreground mode, in separate terminal sessions:

```bash
npm run start:web
```

```bash
npm run start:worker
```

Never start multiple workers. The database lease is an additional guard, not a replacement for process supervision.

## Cloudflare Tunnel

Keep Express on `127.0.0.1:3000`. Configure Cloudflare Tunnel to target `http://127.0.0.1:3000`, set DNS hostname to the origin and require Cloudflare Access authentication. In `.env`, set `APP_BASE_URL=https://your-hostname` and `COOKIE_SECURE=true`. Do not expose the Node port to the public Internet or disable Access because the login page exists.

## Resource and disk checks

```bash
free -h
cat /proc/meminfo | grep -E 'MemAvailable|SwapTotal|SwapFree'
df -h .
du -sh "$HOME/.pub-cache" "$HOME/.gradle" "$ANDROID_SDK_ROOT" 2>/dev/null
ps -eo pid,ppid,pgid,rss,stat,etime,args | grep -E '[f]lutter|[g]radle|[d]art|[j]ava'
```

Recommended initial `.env` values for a low-memory device:

```dotenv
QUEUE_CONCURRENCY=1
GRADLE_HEAP_MB=1024
GRADLE_MAX_WORKERS=1
BUILD_TIMEOUT_MS=3600000
```

If the host is memory-constrained, reduce Gradle heap to 768 MB or 512 MB and close other applications. Some large projects will then fail or run much more slowly; do not raise concurrency to compensate.

## Interrupted build recovery

When the worker starts after an interruption, affected records will show `WORKER_INTERRUPTED`. Check processes and disk. Do not automatically kill an unknown process or retry while an orphan Gradle process might still be writing. Once you have confirmed the previous build is gone, an Owner/Admin can retry in the Build Queue.

## Backups and upgrades

Before upgrading, stop both PM2 apps and backup the SQLite DB. Preserve `.env`, `data/`, `backups/`, and external signing material. Apply V7 migration against a verified copy of the preserved database as described in `DATABASE_MIGRATIONS.md`. The supplied V6 source ZIP does not include a production database or live credential file.
