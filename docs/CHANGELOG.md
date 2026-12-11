# Changelog

## 7.0.0 — Source re-engineering candidate

### Security and authorization
- Build child processes now receive an explicit environment allow-list rather than inheriting the entire server environment.
- Uploaded Flutter ZIP projects no longer receive the operator release keystore; release signing for repository builds requires an explicit trusted repository allow-list.
- Telegram configured GitHub Actions callback now requires Owner/Admin and uses persistent callback receipts to prevent duplicate dispatch.
- Redaction patterns expanded for bearer tokens, common API keys, JWTs, private-key blocks and credential field assignments.
- AI source review redacts and caps supplied Dart content; AI patches are limited to existing Dart files under allowed source/test directories.
- User account enumeration is restricted to Owner/Admin; dashboard settings are redacted on response.
- SSE log filtering is performed in SQL before the per-user event cursor advances.

### Reliability and limits
- Telegram user rate state is bounded and conversation state expires.
- Child log output, job log retention, GitHub API response bytes and streamed artifact downloads have explicit limits/timeouts.
- Shared ZIP entry validation rejects traversal, symlinks, path collisions, duplicates, oversize entries and excessive compression expansion.
- GitHub artifact download cleans partial files on errors and timeout.
- Invalid upload cleanup is enforced; dashboard build submission prevents double click.
- Flutter SDK installer avoids deleting an existing SDK tools directory during a repair path.

### Database and licensing
- SQLite schema version 7 adds license role baselines and persistent Telegram callback receipts.
- A consistent `VACUUM INTO` snapshot is created before file-backed schema upgrades below v7.
- License revoke/expiry restores the pre-license role unless an operator changed the role independently.

### Build artifact validation
- APK/AAB ZIP integrity and expected manifest entry are checked.
- Cryptographic signature verification, package ID inspection and signed-release certification remain future work; no real build was run in the sandbox.

### Documentation and release
- Added baseline audit, feature matrix, dependency inventory, final audit, test report, upgrade/rollback guide, checksums and source release manifest.
- Kept runtime dependency versions and npm lockfile dependency graph; only package version metadata advanced to 7.0.0.

## 6.0.0 — Supplied baseline

See the original V6 release documentation and [`BASELINE_AUDIT.md`](BASELINE_AUDIT.md) for the state observed before V7 changes.
