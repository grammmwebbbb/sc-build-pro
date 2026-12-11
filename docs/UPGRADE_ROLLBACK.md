# V7 Upgrade and Rollback Procedure

This procedure is written for the source candidate. The actual running host topology, service names, deployment directory, `.env`, database path and artifact storage must be inspected by the operator before any cutover. This audit did not deploy to a host or change its configuration.

## Preconditions

1. Confirm exact Node version, OS/architecture, service supervisor and active process names.
2. Confirm active `DATABASE_PATH`, `BACKUP_DIR`, `BUILD_WORKSPACE`, `UPLOADS_DIR`, `ARTIFACT_DIR`, `HOST`, `PORT`, tunnel/proxy and signing configuration without printing secret values.
3. Verify that a tested backup restore exists and that the build worker will run in a suitably isolated, unprivileged environment.
4. Confirm toolchain compatibility and complete a real Debug/Release/AAB smoke build on staging.
5. Do not copy `.env`, database, backup, artifact or signing material into the release source tree.

## Pre-upgrade backup and deployment

1. Stop new build submissions and allow in-flight work to finish; otherwise cancel/mark jobs and inspect for orphan Flutter/Gradle processes before proceeding.
2. Stop the existing web and worker processes using the supervisor already in use. Do not invent a new PM2 process name or replace the existing supervisor.
3. Create a separate verified backup of the active SQLite database using the application's consistent backup function or SQLite backup API. If copying files manually, stop all writers and handle WAL consistently. Keep the backup outside the new source tree with restrictive permissions.
4. Save the existing source tree, `.env`, database, `backups/`, artifacts and external keystore separately. Do not overwrite these using the source ZIP.
5. Extract the V7 source into a new deployment directory or a separately versioned release directory. Preserve existing domain, port, host binding, tunnel, reverse proxy and process naming.
6. Review `.env.example` for new optional configuration names: `ANDROID_TRUSTED_SIGNING_REPOS` and `GITHUB_ARTIFACT_MAX_BYTES`. Add values to the existing runtime environment only after reviewing their intent. Do not copy placeholder values into production secrets.
7. On the staging host, install from the retained lockfile with `npm ci` after checking free disk and the target runtime/native module compatibility. Run `npm run check`.
8. Start only the web service against a **copy** of the database first. The application migration creates a sibling `*.pre-v7-*.sqlite` snapshot via `VACUUM INTO` before schema change. Verify the snapshot and `PRAGMA user_version=7`, row counts and critical records.
9. Start the independent worker only after verifying the DB and host isolation. Run a harmless staging job; validate artifact type, package ID and signature independently with Android tooling.
10. Test Owner/Admin and regular-user object ownership across API, SSE, Telegram and artifact downloads before switching traffic.

## Database migration behavior

- Schema version moves from 6 to 7.
- New tables: `license_role_baselines`, `telegram_callback_receipts`.
- New index: `idx_telegram_callback_expiry`.
- Migration is additive; no existing user, product, license, build, or job-log table is dropped.
- Synthetic V5 and V6 fixture tests proved seeded build rows survive and pre-v7 backups can be opened; the direct V6 fixture backup retains schema version 6. These tests do not replace a migration/restore test against a copy of the actual production database.

## Rollback

A code-only rollback to V6 against a schema-v7 database is not assumed safe.

1. Stop new submissions and stop both V7 processes cleanly.
2. Take a fresh backup of the current V7 database for forensic recovery.
3. Restore the verified **pre-upgrade V6 backup** to the exact configured database path, with both web and worker stopped. Keep the failed V7 DB and all V7 backups separate.
4. Restore the prior source release into its prior deployment directory. Restore the previous `.env` and external config only from operator-controlled backups; do not place them inside a source ZIP.
5. Verify SQLite integrity and expected schema version (6), user/product/license/build history counts and database file ownership/permissions.
6. Restart using the original supervisor, process names, binding, port and proxy configuration. Observe queue and worker state before allowing new builds.
7. Preserve the V7 snapshot and logs until the incident is understood. Do not delete old artifacts or runtime data as part of rollback.

## Restore checks

For a copied database file, the operator may inspect it with the installed SQLite driver or CLI. Example with Node and `better-sqlite3`:

```bash
node - <<'NODE'
const Database = require('better-sqlite3');
const db = new Database(process.env.DATABASE_PATH, { readonly: true });
console.log(db.pragma('integrity_check'));
console.log(db.pragma('user_version'));
console.log(db.prepare('SELECT status, COUNT(*) AS count FROM build_jobs GROUP BY status').all());
db.close();
NODE
```

Run this against a verified **copy** first; do not run upgrade or cleanup commands against a production database without the operator's approved backup and restore point.
