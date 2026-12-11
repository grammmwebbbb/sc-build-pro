# V7 Security Audit and Controls

## Identity and access

- Dashboard login verifies password hashes and regenerates the session after successful login.
- Session cookie is HttpOnly, SameSite Strict and Secure in production when `COOKIE_SECURE=true`.
- Production config requires different high-entropy `SESSION_SECRET`, `JWT_SECRET` and `LICENSE_SIGNING_SECRET` values of at least 32 characters and `COOKIE_SECURE=true`.
- Mutating API requests require a per-session CSRF token using constant-time comparison, excluding the dedicated authenticated webhooks.
- API authorization is checked server-side; user account listing is Owner/Admin-only; build detail/log/artifact requests check job ownership or Owner/Admin role.
- Telegram configured GitHub Actions callback explicitly checks Owner/Admin and persistent callback receipts prevent duplicate dispatch within the receipt TTL.

## Upload, process and data controls

- GitHub repo URLs are restricted to clean HTTPS `github.com` repository paths.
- Process execution uses `shell:false`, an executable allow-list, argument arrays and process-group timeout/cancellation.
- Child environment is explicitly allow-listed; app tokens/session/license/GitHub/AI secrets are not propagated by default.
- Child output and per-job log retention are bounded; logger redacts common credential field assignments and common token formats.
- Uploaded ZIP checks include traversal, absolute/drive paths, symlinks, encryption, duplicate/case collision, file-directory collision, entry counts, entry size, total expanded size and compression ratio.
- Upload size is capped; uploaded ZIPs do not receive operator signing keys.
- AI patch paths are restricted to existing Dart source/test files under allowed directories and must pass `git apply --check` before patch application.
- GitHub API response and downloaded artifact bytes/time are bounded.
- Artifact routes check authenticated job ownership and resolved path containment.

## HTTP/browser controls

- Helmet headers are enabled with a nonce-based CSP.
- Inline scripts receive nonce from the response; dashboard text is generally inserted with `textContent` or escaped template helpers.
- SSE events are authenticated and non-admin log rows are queried by job owner before the cursor advances; heartbeat is sent and interval cleared on request close.
- Health endpoint exposes only service/time marker; detailed system data requires Owner/Admin.
- Temporary file route uses opaque token, expiry, private/no-store headers, MIME derived from content and `nosniff`.

## Database and release hygiene

- SQLite uses WAL, FULL synchronous mode, foreign keys and busy timeout.
- Schema v7 is additive and creates a consistent pre-migration `VACUUM INTO` snapshot before upgrading file-backed schemas below v7.
- Release ZIP excludes `.env` and runtime data, databases, backups, secrets, logs, signing keys, native build outputs, node_modules and temporary files. Archive file names and contents are scanned before release.
- No live secrets or credential file were found in the supplied archive during baseline inspection. Do not interpret prior legacy docs about an older V5 archive as proof that this supplied V6 ZIP contained the same file.

## Critical remaining risk: build isolation

The process environment is reduced, but Flutter packages and Gradle scripts are arbitrary executable code. They run under the worker's OS identity and can still read other files/processes and access network resources available to that identity. The command allow-list is not an OS sandbox. Before accepting untrusted builds in staging/production, isolate the worker in a distinct unprivileged identity or hardened VM/container with per-job filesystem mounts, limited network egress and no unrelated secrets.

## Remaining risks / not proven

- No external SAST/DAST or live dependency audit completed; npm registry DNS failed.
- No full Express/browser E2E was available.
- GitHub workflow YAML, token permissions and artifact retention were not supplied.
- Telegram credentials and Bot API delivery were not available.
- Cloudflare/reverse proxy Access policy and TLS topology were not tested.
- No real Android build or signer/package ID check was performed.
- `adm-zip` extraction can still use significant memory.
- Temporary photo URL registry is in-memory and resets on web restart.
- Some legacy product/payment/feedback callbacks are informational; no payment gateway settlement system is provided.

## Staging checklist

- [ ] Separate and isolate the build worker OS identity/VM from application secrets.
- [ ] Verify target Node version and native SQLite dependency installation.
- [ ] Verify Flutter/JDK/Gradle/Android SDK/NDK compatibility and licences.
- [ ] Perform Debug, Release and AAB smoke builds; verify package ID and signer via Android tooling.
- [ ] Verify GitHub workflow permissions, dispatch correlation and artifact download with least-privilege token.
- [ ] Verify Telegram core commands/callbacks and large artifact handling live.
- [ ] Run auth/object ownership checks for API/SSE/download/bot.
- [ ] Test a copy of the actual V6 database migration and restore.
- [ ] Run `npm audit --omit=dev` on a connected host and resolve material advisories.
- [ ] Verify current proxy/TLS/Cloudflare Access and process-supervisor configuration without changing topology.
