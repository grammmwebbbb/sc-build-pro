# SC BUILD PRO V6 — Baseline Audit (before V7 changes)

## Scope and evidence boundary

The audited input was `SC_BUILD_PRO_V6_SOURCE_WITH_MASTER_PROMPT.zip`. The original archive was left unchanged. Work was performed in a separately extracted working copy. The archive contained 70 entries and approximately 516 KB of uncompressed file data. ZIP member names were checked for absolute paths and traversal before extraction. No live `.env`, SQLite runtime database, database backup, private signing key, `key.properties`, or credential file was found in the supplied archive. `.env.example` contains configuration names/placeholders only.

The archive includes the Node/Express application, SQLite schema and migration helpers, independent worker, Telegram bot, Flutter/Gradle and GitHub Actions adapters, dashboard HTML, test source and legacy fixture JSON. A full legacy V5 implementation was not included, so parity claims beyond the supplied compatibility map cannot be established.

## Runtime / baseline

| Item | Observed value |
|---|---|
| Package | `sc-build-pro` |
| Initial package version | `6.0.0` |
| Minimum Node runtime | `>=20.3.0` |
| Lockfile | npm lockfile v3; 300 package entries |
| Initial test baseline | `npm run check`: 17 passed, 0 failed |
| Initial JavaScript syntax scan | 36 files passed |
| Audit host | Linux x86_64, Node 22.16.0, npm 10.9.2, OpenJDK 21.0.12 |
| Available build tooling | `unzip`, `zip`, `sha256sum` |
| Missing tooling | Flutter, Dart, Gradle, Android `sdkmanager`, ADB, PM2 |
| Disk / memory at check | about 30 GB free disk; about 4.7 GiB available memory |

The test suite initially ran without installing dependencies. It used Node's built-in SQLite compatibility path because `better-sqlite3` was not installed in the sandbox. The production native module path therefore requires deployment validation.

## Architecture discovered

- `index.js`: web process, Express routes, session/auth, dashboard and Telegram polling when configured.
- `worker.js`: separate persistent queue worker and build-result delivery client.
- `src/queue/queue.js`: SQLite-backed queue, worker lease, polling, retries, cancellation request, log persistence and recovery.
- `src/services/build-worker.js`: job-kind dispatch and final artifact existence/size check.
- `src/services/flutter/local-builder.js`: repository / uploaded ZIP local Flutter tasks, Web2APK, signing configuration and Android artifact container checks.
- `src/services/github/client.js`: GitHub dispatch, run correlation, polling and artifact download.
- `src/bot/bot.js`: Telegram commands, callbacks, file intake, progress and notifications.
- `src/database/`: SQLite schema, v6 migrations, legacy JSON import and repositories.
- `src/web/server.js`, `src/web/routes/api.js`, `src/middleware/`: web server, APIs, auth, CSRF, RBAC, SSE and upload handling.
- `src/services/ai/`: provider integration and optional AI patch workflow.
- `views/`: dashboard and login HTML.

## Baseline feature map (summary)

| Area | Baseline state | Source evidence | Risk / comment |
|---|---|---|---|
| Dashboard / REST | Implemented, not E2E verified | `src/web/server.js`, `src/web/routes/api.js`, `views/` | API integration was not run against a live server/browser. |
| SSE progress / logs | Implemented, partial | `api.js`, `queue.js` | Log cursor originally paged global logs before owner filtering; fixed in V7. |
| Auth / sessions / CSRF / roles | Implemented, not comprehensively integration-tested | `src/web/auth.js`, `src/middleware/security.js` | Route-by-route role bypass testing was incomplete at baseline. |
| Telegram bot | Partial | `src/bot/bot.js` | Some legacy commerce / feedback callbacks are informational compatibility responses. |
| Persistent queue / worker | Implemented, partial recovery model | `src/queue/queue.js`, `worker.js` | Interrupted jobs become failed with `WORKER_INTERRUPTED`; not a distinct `interrupted` DB status. |
| Local Flutter / Gradle | Implemented in source; not verifiable in sandbox | `local-builder.js`, `build-worker.js` | No Android toolchain, no APK/AAB build proof. |
| GitHub Actions | Partial | `src/services/github/client.js` | Remote workflow YAML, tokens and live run were not supplied. |
| Web2APK | Implemented in source; not verifiable | `local-builder.js`, `build-worker.js` | Needs real Flutter build; generated WebView enables JavaScript. |
| AI provider / autofix | Partial | `src/services/ai/` | Provider E2E not run; patch safety/review limitations existed. |
| License / product / credits | Partial | `src/services/license/`, database, bot/API | License role restoration and expiry handling needed improvement. |
| Product payment settlement | Missing / not implemented | legacy map and API/Telegram handlers | No real gateway verification or settlement flow. |
| SQLite migration | Implemented through v6 | `src/database/index.js`, `schema.sql` | No pre-upgrade snapshot guarantee in the initial migration path. |
| Artifact integrity | Partial | `local-builder.js`, `build-worker.js` | ZIP/size checks did not verify signature or package identity. |
| Build isolation | Broken / not present | `src/utils/child-process.js`, local builder | Build children inherited application environment; app-level process runner was not an OS sandbox. |
| Legacy V5 parity | Not verifiable | `docs/LEGACY_FEATURE_MAP.md` | Prior V5 implementation is not part of the supplied ZIP. |

## Baseline P0 / P1 / P2 findings

### P0 — address before exposing staging builds

1. Build subprocesses inherited the web/worker process environment. A user-controlled Gradle/Flutter build could read configured application secrets from its environment.
2. Uploaded Flutter ZIP projects could receive the operator's configured release signing material through the shared local build path. Untrusted Gradle scripts could access it.
3. Telegram callback handling for configured GitHub Actions build could enqueue a privileged operation without the matching Owner/Admin authorization used by the web API.
4. Callback replay was not durably idempotent, allowing duplicate GitHub build dispatch from repeated callback delivery.

### P1 — reliability, authorization and data handling

1. Per-user Telegram rate-window state was unbounded; conversational state had no expiry.
2. Child output / per-job log growth and GitHub API / artifact download sizes needed hard bounds.
3. AI Dart review could forward raw code to a provider without redaction; AI autofix did not restrict the changed file set tightly enough.
4. License revoke/expiry could leave a role inconsistent with the user's pre-license role.
5. ZIP-processing paths needed common validation for duplicate/colliding paths and symlink metadata.
6. Invalid upload early-return paths could leave a temporary upload behind.
7. SSE log cursor advanced through global logs before filtering non-admin users, allowing a user's own events to be skipped under interleaved traffic.
8. Reseller account-listing permission was broader than the role's intended limited view.
9. Flutter installer could remove an existing SDK tools directory in one repair case.

### P2 — documentation and release hygiene

1. The source documentation still described V6 schema version and did not fully explain actual state names / recovery behavior.
2. No final source release manifest / checksum / release-specific audit evidence was in place.
3. The current sandbox could not verify Node 20, PM2, Flutter, Android SDK/NDK, live Telegram, live GitHub Actions or the production host.

## Dependency inventory

See [`DEPENDENCY_INVENTORY.md`](DEPENDENCY_INVENTORY.md). Dependencies were not bulk-upgraded. An online `npm audit` could not complete because the sandbox could not resolve `registry.npmjs.org`; no advisory status is inferred from this failure.

## Baseline decision

V6 had a useful modular foundation and an initially passing 17-test baseline, but it was not suitable to declare staging-ready until the secret-inheritance, keystore exposure, callback authorization/idempotency and release/migration documentation findings were addressed. The V7 implementation and remaining constraints are recorded in `FINAL_AUDIT_REPORT.md` and `TESTING_REPORT.md`.
