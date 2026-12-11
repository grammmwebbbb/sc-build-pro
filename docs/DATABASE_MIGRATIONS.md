# SQLite Schema and Upgrade Guide — V7

## Current schema version

V7 uses SQLite `PRAGMA user_version = 7` and the `schema_migrations` ledger. Before a file-backed database below v7 is modified, `initializeDatabase()` calls `VACUUM INTO` to create a consistent sibling snapshot named `*.pre-v7-<pid>-<uuid>.sqlite`; it verifies the resulting file and applies restrictive permissions.

Version 6 introduced `build_jobs.cancel_requested`, `build_jobs.worker_pid` and `worker_locks`. Version 7 adds:

- `license_role_baselines(user_id, baseline_role, applied_role, created_at)` to restore pre-license roles safely.
- `telegram_callback_receipts(callback_key, expires_at, created_at)` and `idx_telegram_callback_expiry` for persistent callback idempotency.
- `schema_migrations` record `7 / license-role-baselines-and-idempotent-telegram-callbacks`.

The migration is additive; it does not drop existing users, products, licenses, build rows or job logs. A synthetic V5 fixture with a succeeded build row migrated to v7 and the pre-v7 snapshot was reopened to verify the row. The real operator database was not supplied or migrated.

## Upgrade procedure

Follow [`UPGRADE_ROLLBACK.md`](UPGRADE_ROLLBACK.md). In summary: stop writes/builds, take and verify a separate backup, deploy source into a new directory, preserve `.env`/database/artifacts/keystore externally, test a copy of the database, verify schema v7 and row counts, then start the web/worker processes using the existing host topology.

## Rollback

A code-only downgrade to V6 against a schema-v7 database is not assumed safe. Stop V7, back up the current DB for recovery, restore the verified pre-upgrade V6 snapshot, restore the prior code and `.env` from operator-controlled backups, then verify schema version and core row counts. Do not delete V7 data or production artifacts as part of rollback.

## WAL / backup notes

- `openDatabase()` enables WAL, synchronous FULL, foreign keys and a 10-second busy timeout.
- Use SQLite backup API or the application's backup operation for a consistent backup.
- When manually copying a SQLite file, stop all writers and ensure WAL state is handled consistently; do not restore unrelated WAL/SHM sidecars.
- Protect DB, snapshots and backups with private directory/file permissions.

## Legacy JSON import

The explicit legacy import helper remains in `src/database/migrate.js`. It reads the supported user, stats, product, panel account and premium JSON files from the configured legacy root. Review the import report and preserve the original source export until counts and sample records are reconciled. Do not include production JSON exports in the source release ZIP.
