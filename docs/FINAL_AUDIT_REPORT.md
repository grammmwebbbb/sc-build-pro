# SC BUILD PRO V7.0.0 — Final Source Audit Report

## Executive result

The supplied V6 archive has been re-engineered in a separate working copy and packaged as a V7.0.0 source candidate. High-risk application-level findings were patched and regression-tested. The local quality gate passes, and a V5-style SQLite fixture was migrated to schema v7 while preserving test history and a verified pre-migration snapshot.

**Release decision: staging candidate only after the remaining host-isolation and environment checks are completed. Not production-ready / not field-certified.** The application-level child environment filter does not sandbox arbitrary Flutter/Gradle build code. Do not accept untrusted builds on a host sharing the same OS account with production secrets or other users' private files.

## Findings and changes

| Finding in baseline | V7 change | Evidence / state |
|---|---|---|
| Build subprocesses inherited full process environment | `buildChildEnvironment()` passes explicit toolchain/runtime variables only; arbitrary overrides are rejected | Unit test confirms BOT token, session secret and arbitrary override are absent. This is an environment filter, not OS isolation. |
| Uploaded projects could receive operator keystore | Uploaded ZIP build path no longer gets operator keystore settings; repository signing only allowed for configured trusted repository allow-list | Code review; signed builds not executed. |
| Telegram GitHub Actions callback did not enforce the web role policy | Owner/Admin gate added before enqueue | Test middleware covers RBAC; bot live E2E not run. |
| Duplicate Telegram GitHub callback could enqueue duplicate dispatch | Callback receipt hashed and persisted in SQLite with expiry, uniqueness and bounded retention | Persistent callback helper test across recreated helper instances passed. |
| Telegram rate limiter map unbounded / state stale | Bounded user map and 2-hour state TTL | Helper test; Telegram live test not run. |
| Child / job logs could grow without adequate caps | Child log bytes bounded; per-job log history capped; logger redaction broadened | Child output-limit and redaction tests passed. |
| AI review could forward raw Dart source | Review input is redacted and length-limited before provider call | Code path review; external provider not configured/tested. |
| AI patch could touch sensitive project files | Patch scope restricted to existing `.dart` files under `lib/`, `test/`, `integration_test/`; symlink/rename paths rejected | Allow-list unit test passed; no live provider patch run. |
| ZIP path aliases / symlink / duplicate names | Shared ZIP metadata validator added for upload build and modifier/compress flows | Traversal, symlink, duplicate and expansion tests passed. `adm-zip` memory caveat remains. |
| License revoke/expiry could leave role elevated or overwrite a manual role | Baseline role ledger and role recalculation added | Revoke, expiry, concurrent-license and manual-override tests passed. |
| API settings could expose credential-looking values | Settings payload is redacted; secrets remain environment-only by contract | Logger redaction test passed. Do not persist live secrets in settings. |
| Reseller could enumerate user accounts | `/api/users` is Owner/Admin only | Route inspection; Express end-to-end role test not run. |
| SSE global cursor could skip user logs | User-specific log SQL filter is applied before pagination/cursor advancement | Regression test with interleaved users passed. |
| Dashboard could queue duplicate builds by repeated click | Build submit button disabled while request pending | Static source review; no browser E2E. |
| Invalid ZIP upload could leave temp file | Invalid ZIP early return removes the file | Source review. |
| Flutter installer could delete existing SDK tools | Destructive `rm -rf` path removed; installer fails safely if repair is needed | `bash -n` passes; script not executed against real SDK. |
| Migration had no guaranteed pre-upgrade snapshot | `VACUUM INTO` backup created before schema v7 upgrade | V5 fixture migration test opens and verifies snapshot; real production DB not migrated. |
| GitHub response/artifact size and timeout controls weak | API response cap, streamed artifact cap and timeout cleanup added | API response size helper tests passed; live artifact stream not exercised. |
| AI build log/source and provider response boundaries needed strengthening | Build logs are redacted before AI submission; provider responses are size-capped, redirects rejected and provider error text redacted | AI log redaction and provider response size cap regression tests passed; provider live E2E not run. |
| Android output validation too broad | APK/AAB ZIP container and expected manifest entry checked | Negative artifact test passed; package ID, cryptographic signature and release signing are **not** verified. |

## Feature status

See [`FEATURE_MATRIX.md`](FEATURE_MATRIX.md) for the full subsystem table. The most important remaining partial/missing areas are real Android toolchain execution, remote GitHub workflow verification, Telegram live E2E, payment settlement, full legacy parity, cryptographic APK/AAB signing/package ID verification, and full build isolation.

## Database and compatibility

- SQLite schema version advanced from 6 to 7 additively.
- Added `license_role_baselines` and `telegram_callback_receipts`; added an expiry index.
- Before a file-backed database is migrated, `VACUUM INTO` creates a sibling `.pre-v7-...sqlite` snapshot with restrictive permissions.
- Synthetic V5 and V6 database fixtures containing succeeded build rows migrated to v7; history remained and pre-migration snapshots reopened. The direct V6 fixture backup retained user_version 6. These are fixture tests, not a copy of a production database.
- The actual user's live database was not available and was not migrated.
- Package lockfile version 3 was retained; runtime dependency ranges were not mass-upgraded.

## Test and environment evidence

See [`TESTING_REPORT.md`](TESTING_REPORT.md). Final run: 31 passed, 0 failed, 0 skipped; static audit passed 39 JS files, 2 inline scripts, 1 shell script and 4 JSON files. Executed on Linux x86_64, Node 22.16.0, OpenJDK 21.0.12. Flutter/Android SDK, Gradle, ADB, PM2 were not installed. `npm audit` could not reach registry DNS and is unknown.

## Residual P0 / staging blockers

1. **OS-level build isolation:** Flutter/Gradle plugins and build scripts execute arbitrary code. Environment filtering does not stop same-UID file/process access. Run the build worker in a distinct unprivileged OS identity or a properly isolated VM/container/sandbox with only job-scoped files mounted and no unrelated production secrets. This has not been configured or tested in this sandbox.
2. **Signing verification:** Android package ID, APK/AAB signer certificate and actual release-signed status are not verified by current validator. Do not treat a structurally valid release artifact as a verified signed release.
3. **Real toolchain run:** Node 20.3+ exact target, Flutter, Android SDK/NDK, JDK/Gradle compatibility and a real debug/release/AAB output remain unverified.
4. **External integrations:** Telegram Bot API, GitHub Actions workflow permissions/run/artifact, webhook secrets and Cloudflare/tunnel/proxy access have not been tested live.
5. **Data upgrade:** run the migration against a verified copy of the real V6 database, test restore, inspect row counts and obtain operator approval before cutover.
6. **Dependency advisories:** live `npm audit` did not return data due sandbox DNS failure.

## Deployment compatibility boundary

No domain, host binding, port, tunnel, reverse proxy, deployment directory, process name, service user, supervisor, or strategy was changed by this source work. Existing `ecosystem.config.js` and deployment docs are retained. Confirm the actual host's process list and configuration before deployment; do not replace `.env`, SQLite data, backups or keystore during a source upgrade.

## Conclusion

V7 closes several concrete defects in the supplied source and has reproducible local test evidence. It remains a source release candidate, not an assurance of production readiness. Staging must be blocked until the isolation, artifact signing, target toolchain, external integration and real database restore checks above pass.
