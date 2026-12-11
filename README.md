# SC BUILD PRO V7.0.0

Flutter build orchestration with a browser administration dashboard, Telegram Bot API integration, persistent SQLite queue, local Flutter/Gradle builds, explicit GitHub Actions dispatch, Web2APK, and build-artifact delivery.

V7 is a targeted reliability/security release built from the supplied V6 source. The original ZIP is preserved unchanged; this source release does not include private credentials, runtime databases, backups or build artifacts. It is a staging candidate only: Android toolchain, live integrations and deployment-host checks still require operator verification.

## Supported runtime

- Node.js 20.x (minimum 20.3) and npm.
- Ubuntu 22.04 / Debian-based Linux, including ARM64 Ubuntu PRoot under Termux.
- SQLite through `better-sqlite3` (native module; build tools are needed when a compatible prebuilt binary is unavailable).
- Flutter SDK, Android command-line tools, Android platform/build tools, and JDK for local Android builds.
- PM2 is optional. No systemd requirement is introduced.

The audit sandbox ran tests on Node 22.16.0, not on the user's Termux host. Compatibility is constrained to Node >=20.3 by source APIs and package metadata; verify installation in the actual Node 20 environment before production cutover.

## Fresh installation

From the extracted project directory:

```bash
node --version
npm --version
cp .env.example .env
nano .env
```

Generate separate high-entropy secrets and insert them into `.env`:

```bash
openssl rand -base64 48
openssl rand -base64 48
openssl rand -base64 48
```

Set `SESSION_SECRET`, `JWT_SECRET`, and `LICENSE_SIGNING_SECRET` to three different generated values. Set a unique `BOOTSTRAP_ADMIN_USERNAME` and a strong `BOOTSTRAP_ADMIN_PASSWORD` of at least 16 characters. The Owner account is created only when the database does not already contain an Owner; the bootstrap password is not used to overwrite an existing account.

Install dependencies and run preflight checks:

```bash
npm ci
npm run check
```

Install the Flutter / Android toolchain only on a machine that will perform local builds:

```bash
bash install_flutter.sh
```

The script installs prerequisites and SDK packages, then asks you to review Android SDK licenses interactively. Do not treat a skipped license prompt or an unsuccessful `flutter doctor` as a successful Android toolchain install. For optional NDK installation, set `ANDROID_NDK_VERSION` before running the script. SDK platform and build-tools package names can be overridden using `ANDROID_PLATFORM_PACKAGE` and `ANDROID_BUILD_TOOLS_PACKAGE`.

Check the toolchain before dispatching a real build:

```bash
flutter doctor -v
java -version
printf 'ANDROID_SDK_ROOT=%s\n' "$ANDROID_SDK_ROOT"
df -h .
free -h
```

## Run the web server and worker separately

The web process accepts API requests and stores jobs in SQLite. The independent worker polls SQLite and performs Flutter / GitHub builds. Restarting the dashboard does not stop the worker's active Gradle process.

Run in two shells for a first test:

```bash
npm run start:web
```

```bash
npm run start:worker
```

Or supervise both with PM2:

```bash
npm install --global pm2
pm2 start ecosystem.config.js
pm2 status
pm2 logs sc-build-pro-web
pm2 logs sc-build-pro-worker
pm2 save
```

For Ubuntu PRoot, do not run `pm2 startup` unless you have verified that a compatible init system is available. PRoot commonly has no systemd. Start the PM2 daemon from a persistent Termux session, `tmux`, or another process supervisor that your PRoot environment actually supports. Keep the Android device awake while building and configure Termux battery settings so the process is not suspended. A PRoot process cannot guarantee builds will survive Android process eviction or a device reboot.

For a web-only start without PM2:

```bash
npm run start:web
```

Start the worker separately. Do not start a second worker; a SQLite lease and process identity check prevent concurrent worker instances.

## Reverse proxy / Cloudflare Tunnel

The default listener is `127.0.0.1:3000`. Keep it private and publish it through Cloudflare Tunnel or a reverse proxy that terminates HTTPS. Set:

```dotenv
HOST=127.0.0.1
COOKIE_SECURE=true
APP_BASE_URL=https://build.example.com
```

The Express app trusts one proxy hop in production. If your topology has a different number of trusted proxy hops, configure `trust proxy` deliberately in `src/web/server.js`; never expose the app directly to an untrusted network with proxy trust enabled. Protect the Cloudflare hostname with an Access policy, and restrict the dashboard to the operators who need it.

## Build modes and sources

- **Flutter repository**: provide a public `https://github.com/owner/repo` URL and branch. It is cloned into a private temporary workspace and built locally.
- **Flutter ZIP**: upload a ZIP (maximum 100 MB) containing `pubspec.yaml` at its root or one directory below. The extractor rejects unsafe paths, symlinks, excessive entries, large expanded archives, and extreme compression ratios.
- **GitHub Actions**: Owner/Admin can dispatch the explicitly configured repository using the separate `github_actions_build` job type. Configure `GITHUB_TOKEN`, `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_WORKFLOW_FILE`, and branch. The workflow must accept the inputs sent by `GitHubClient` and publish an artifact ZIP. Configure the Genetik repository independently if it is used.
- **Web2APK**: creates a Flutter WebView Android project locally, or uses the configured Web2APK workflow when the normal GitHub Actions repository settings are ready. The WebView currently permits JavaScript because many websites require it; only embed domains you trust.
- **Output**: Debug APK, Release APK, or AAB. A release keystore is optional. If release signing is not configured, Flutter's default signing behavior may produce an artifact unsuitable for Play Store production distribution.

For release signing, configure all four values together: `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. Store the keystore outside the repository; exclude it from uploads and backups shared with users. The app writes `android/key.properties` with restrictive permissions only inside the temporary build workspace.

## Constrained ARM64 / PRoot tuning

Default settings are conservative and serial:

```dotenv
QUEUE_CONCURRENCY=1
GRADLE_HEAP_MB=1024
GRADLE_MAX_WORKERS=1
BUILD_TIMEOUT_MS=3600000
```

The build engine writes managed `android/gradle.properties` settings for heap, one Gradle worker, no Gradle parallelism/daemon, disabled VFS watching, and in-process Kotlin compilation. Unmanaged properties are retained. This reduces simultaneous processes and memory pressure; it cannot eliminate out-of-memory kills, Android low-memory killer behavior, PRoot limitations, or insufficient disk space.

Check disk and memory before building. Keep several GB of free storage for Flutter package caches, Android SDK/NDK downloads, Gradle caches, extracted sources, and output artifacts. If a build is interrupted, inspect the process tree and workspace before retrying.

### Understanding `assembleDebug` exit code 130

Exit code 130 conventionally represents termination by SIGINT (`128 + 2`). It does not identify the initiator. The source logs alone cannot distinguish user cancellation, terminal/session interruption, supervisor stop, host/PRoot signal delivery, or a child process reacting to an interrupt. V7 records process exit and cancellation/timeout context and propagates stop signals to the process group, but the historic failure cannot be retrospectively attributed without the original timestamped worker/Gradle logs and host events.

## Queue recovery and job states

- SQLite persists job state, payload, progress, result, and logs.
- One dedicated worker owns a process-identity lease. A second live worker refuses to start.
- The worker polls every second so jobs enqueued by the web process are found even while idle.
- Job concurrency, pending jobs, per-user jobs, retry count, and payload size are bounded.
- On worker restart, jobs left `running` are marked `failed` as `WORKER_INTERRUPTED`; they are **not** automatically queued again because the previous Flutter/Gradle child process may still exist.
- Before retrying an interrupted job, inspect for orphan `flutter`, `dart`, `java`, and `gradle` processes and check disk/memory. An Owner/Admin retry is explicit confirmation. If the old build is still running, do not retry it yet.
- Graceful worker shutdown stops claiming new jobs and waits up to the build timeout plus one minute for active builds. A forced kill or device eviction can still interrupt a build.
- Successful state is saved only after the worker has a file artifact and validates the local APK/AAB ZIP container or GitHub artifact ZIP. Artifact downloads are scoped to the owner or Owner/Admin role.

## Photo to URL

Photo-to-URL streams Telegram file bytes to private disk storage, validates the actual image signature (PNG, JPEG, GIF, WebP, BMP, AVIF), creates a random opaque URL token, and serves it inline with the matching MIME type. The link is temporary, memory-indexed, and normally expires after one hour. Links do not survive a web process restart, are not public permanent hosting, and unsupported formats such as SVG are rejected to avoid active-content risks.

## Database migration and upgrade

V7 uses SQLite `PRAGMA user_version=7` plus `schema_migrations`. It adds role-baseline and Telegram callback-receipt tables, and creates a consistent pre-upgrade snapshot for file-backed databases below v7. See `docs/UPGRADE_ROLLBACK.md` before upgrading.

For an existing installation, stop writes/build dispatch, back up the database, preserve `.env`, `data/`, `backups/`, and the existing signing material in a secure location, then deploy the V7 code separately. Example backup:

```bash
mkdir -p backups
cp -a data/sc-build.sqlite "backups/pre-v7-$(date +%Y%m%d-%H%M%S).sqlite"
```

Keep the old code and the backup until the new web/worker pair has been tested. Do not overwrite or delete the production database as part of source deployment. Start V7 against a verified copy of the existing `DATABASE_PATH` first; check `PRAGMA user_version=7`, key row counts and restore procedure before retiring the previous source.

Legacy JSON import is only attempted when the principal user/product/migration tables are empty. To migrate JSON explicitly, place the source files under `LEGACY_DATA_DIR` and run `node scripts/migrate.js --from /absolute/path/to/legacy-root` (or set `LEGACY_DATA_DIR` in `.env`). The importer looks for `users.json`, `stats.json`, `data/user.json`, `data/products.json`, and `data/premium.json` (also their `legacy-data/` equivalents as listed in `src/database/migrate.js`). Review the printed import report before deleting any source export. Never place the actual user export in the public source ZIP.

## Backups and retention

- Scheduled SQLite backup runs daily at `BACKUP_TIME` (default 03:15 Asia/Jakarta) and keeps the configured retention window.
- Owner can request a backup from the dashboard; it is written with restrictive file permissions and can be delivered to the configured Telegram chat.
- Temporary uploads are pruned after approximately three days. Build artifacts are pruned after `ARTIFACT_RETENTION_DAYS` (default 14). The build record remains in SQLite; an expired artifact is shown as unavailable.
- Temporary Photo-to-URL file tokens are in-memory; restart invalidates them.

Restore by stopping both processes, copying a verified SQLite backup over the configured database path, restoring a matching WAL-free snapshot from the same backup process, then restarting and checking the dashboard. Do not copy an unrelated `.sqlite-wal` or `.sqlite-shm` into place.

## Checks and tests

```bash
npm run check
bash -n install_flutter.sh
```

The automated suite covers schema/migration, queue persistence and cross-process polling, worker single-instance protection, interrupted-job retry policy, license signatures, validation, log slicing, release signing configuration, Gradle resource settings, temporary image links, MIME sniffing, Android artifact rejection, and child-process cancellation/timeouts.

The source archive was tested in the provided sandbox on Node 22.16.0. A real Android APK/AAB build, live GitHub Actions dispatch, Telegram delivery, Cloudflare tunnel connection, dependency vulnerability scan against the live registry, and end-to-end browser test could not be performed in the audit environment. No APK build is claimed by this release.

## Security notes

- Do not commit `.env`, user databases, WAL/SHM files, backups, APK signing keystores, `key.properties`, or credentials.
- No live credential file was found in the supplied V6 archive during this audit. Never reuse or distribute any credential that may have been present in other older bundles; rotate it if exposure is suspected.
- Use different 32+ character secrets for session, JWT, and license signing in production.
- Set a strong Owner bootstrap password and delete it from deployment environment after the Owner account has been created, then rotate/restart if your process manager stores environment snapshots.
- Keep `/api/system`, user, product, license, and backup operations behind Owner/Admin authorization. Reseller views are read-only in the dashboard.
- GitHub personal access tokens must be fine-grained and limited to the target repository/workflows and artifact access required.

## Version and support boundary

Version: **7.0.0**. See `docs/BASELINE_AUDIT.md`, `docs/FEATURE_MATRIX.md`, `docs/FINAL_AUDIT_REPORT.md`, `docs/TESTING_REPORT.md` and `docs/UPGRADE_ROLLBACK.md` for the evidence and remaining staging blockers.
