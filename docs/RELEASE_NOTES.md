# SC BUILD PRO V7.0.0 — Release Notes

V7 is a targeted security/reliability re-engineering of the supplied V6 source, not a ground-up replacement.

## Key changes

- Child processes use an explicit environment allow-list and bounded output.
- Uploaded ZIP builds do not receive operator release keystore material; repository signing is restricted by explicit trust allow-list.
- Telegram GitHub Actions callback enforces Owner/Admin and persists idempotency receipts in SQLite.
- Telegram rate state and conversation state have bounds/expiry.
- ZIP guard now rejects traversal, symlink, duplicate/colliding paths, encrypted entries and excessive expansion.
- AI source review/build-log forwarding is redacted; provider response size, redirects and error text are constrained; AI patches are restricted to selected Dart source/test directories.
- License role restoration after revoke/expiry is tracked and tested.
- GitHub API response and artifact download limits/timeouts are enforced.
- SSE owner filtering now occurs before per-user cursor advancement.
- Dashboard build form blocks repeated submissions; upload cleanup and Flutter SDK repair safety improved.
- Database advances additively to schema v7 with pre-migration `VACUUM INTO` backup.

## Release hygiene

The V7 archive includes source, test, config, docs, lockfile and `.env.example`; it excludes runtime databases, backups, live env files, credential files, logs, node_modules, Android build output, keystores and temporary artifacts. The release contains a SHA-256 file manifest and external archive checksum.

## Validation boundary

The final local check is 31 passed, 0 failed, 0 skipped, including synthetic V5 and V6 database migration fixtures. No real Android build, live Telegram/GitHub integration, production database migration, PM2 deployment or host isolation verification was performed. See `TESTING_REPORT.md`, `FINAL_AUDIT_REPORT.md` and `KNOWN_LIMITATIONS.md`.
