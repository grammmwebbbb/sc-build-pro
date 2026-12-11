# SC BUILD PRO V7 — Feature Matrix

Status reflects code inspection and local tests only, not field certification.

| Feature / flow | Status | Main source locations | Evidence / boundary |
|---|---|---|---|
| Dashboard login and session | Implemented; staging E2E pending | `src/web/auth.js`, `src/middleware/security.js`, `src/web/server.js` | Password hash verification, session regeneration, CSRF middleware and role lookup are present; live HTTP/browser tests not run. |
| Dashboard build controls | Implemented; UI integration partial | `views/dashboard.html`, `src/web/routes/api.js` | Build form blocks double submit; requests still require live browser validation. |
| REST API authorization | Implemented in inspected routes; integration coverage partial | `src/web/routes/api.js` | `/users` Owner/Admin only; build ownership checks are server-side. Direct integration tests against Express were not run. |
| SSE queue / build updates | Implemented; browser E2E pending | `src/web/routes/api.js`, `src/queue/queue.js` | Owner-scoped SQL log cursor regression test passed; heartbeat and close cleanup exist. Browser reconnect UX not independently E2E tested. |
| Telegram core commands | Partial | `src/bot/bot.js` | Commands for build, status, credits, redeem and Owner/Admin operations exist; live Telegram test not run. |
| Telegram legacy callbacks | Partial | `src/bot/bot.js`, `docs/LEGACY_FEATURE_MAP.md` | Some product/payment/feedback flows remain informational compatibility messages. |
| Telegram GitHub Actions callback | Implemented with role/idempotency guards | `src/bot/bot.js`, `src/bot/callback-guard.js` | Owner/Admin required; durable receipt stored in SQLite; regression test passed. Telegram live E2E not run. |
| Persistent SQLite queue | Implemented | `src/queue/queue.js`, `src/database/schema.sql` | Single worker lease, polling, concurrency limits, retry and cancellation paths tested. |
| Restart recovery | Partial by explicit design | `src/queue/queue.js` | Jobs left `running` become `failed` with `WORKER_INTERRUPTED`; never auto-requeued. This is not an `interrupted` DB state. Orphan child cleanup after forced worker death remains an operator task. |
| Local Flutter repository build | Implemented in source; NOT RUN | `src/services/flutter/local-builder.js`, `src/services/build-worker.js` | Build mode/task selection exists. No Flutter/SDK/Gradle in this sandbox; no APK/AAB claim. |
| Uploaded Flutter ZIP build | Implemented in source; NOT RUN | `src/services/flutter/local-builder.js`, `src/utils/zip-guard.js` | Upload path has ZIP entry validation and operator signing material is not passed. Real build/ZIP extraction under Flutter not run. |
| Debug APK / Release APK / AAB | Partial / NOT RUN | local builder | Artifact check verifies size, ZIP integrity and expected manifest entry; signature, package ID and signed/unsigned status are not verified by this code. |
| Release signing of trusted repository | Partial | `local-builder.js`, config | Allowlist via `ANDROID_TRUSTED_SIGNING_REPOS`; actual secret/keystore safety depends on host isolation and trusted repo code. No signed build performed. |
| Web2APK | Implemented in source; NOT RUN | `local-builder.js`, `build-worker.js` | Local and workflow branches exist; real Flutter build and generated app behavior not verified. |
| GitHub Actions dispatch / poll | Partial | `src/services/github/client.js` | Validated workflow/branch and run correlation present; remote workflow/token/permissions not supplied; live dispatch not run. |
| GitHub artifact download | Implemented with limits; integration NOT RUN | `src/services/github/client.js` | Response cap test and streamed artifact size/timeout code present; live network and real Actions artifact not tested. |
| AI providers | Partial | `src/services/ai/providers.js` | Registry/adapters present; provider keys/models/quota/network not available for E2E. |
| AI autofix | Partial with narrowed patch scope | `src/services/ai/autofix.js` | Existing Dart files in allowed folders only; path allow-list unit test passed. Full provider-generated diff, tests and rollback were not E2E run. |
| License signing / role restoration | Implemented for tested paths | `src/services/license/license.js` | Signature verification, tamper rejection, revoke/expiry role restore, manual override preservation tests passed. |
| Product catalog | Partial | `src/web/routes/api.js`, bot | Catalog operations exist; checkout/payment settlement isn't implemented. |
| Payment settlement / QR / DANA | Missing | legacy callback references | Informational paths only; no payment gateway callback, verification, reconciliation or settlement. |
| Database migration V7 | Implemented for tested V5 fixture | `src/database/index.js`, `schema.sql` | Pre-migration `VACUUM INTO` snapshot verified in test; build history preserved in synthetic fixture. Real production DB not migrated. |
| Backup/restore process | Partial | `src/utils/backup.js`, migration docs | Pre-v7 backup path verified; end-to-end operator restore to a real deployment was not run. |
| Build process environment isolation | Improved; NOT an OS sandbox | `src/utils/child-process.js` | Explicit child env allow-list and bounded output tested. Same-UID build code may still read files and processes available to that OS user. |
| ZIP upload safety | Implemented guard; extraction memory caveat | `src/utils/zip-guard.js`, local builder | Traversal, symlink, duplicate path, expansion/ratio tests passed; `adm-zip` metadata/content processing may consume substantial memory. |
| Deployment / PM2 / Tunnel | Not verified | `ecosystem.config.js`, `docs/DEPLOYMENT_PROOT.md` | Configuration preserved; PM2 and tunnel were not available in sandbox. |
| Full V5 legacy parity | Not verifiable | `docs/LEGACY_FEATURE_MAP.md` | Supplied V5 source isn't part of archive; source map documents known non-parity areas. |

Status meanings:
- **Implemented**: code path exists and its local test evidence is stated.
- **Partial**: code exists but a documented behavior, integration, verification or legacy branch is absent.
- **Missing**: no functional implementation was found for the described capability.
- **NOT RUN / not verifiable**: environment or external credentials/source needed; no success implied.
