# V7 Major File Change Map

This file lists significant V7 changes. See `BASELINE_AUDIT.md`, `FEATURE_MATRIX.md` and `FINAL_AUDIT_REPORT.md` for full findings and evidence.

| Area | Files | V7 change |
|---|---|---|
| Runtime / release metadata | `package.json`, `package-lock.json`, `index.js`, `worker.js`, `views/dashboard.html`, `.env.example` | Version metadata V7.0.0; new config examples; visible dashboard/worker version updated. Lockfile dependency graph retained. |
| Process execution | `src/utils/child-process.js` | Explicit child environment allow-list, bounded output/logging, existing shell-free executable allow-list/process-group termination retained. |
| Telegram | `src/bot/bot.js`, `src/bot/guards.js`, `src/bot/callback-guard.js` | Bounded rate windows, conversation-state expiry, sensitive source redaction, Owner/Admin GitHub callback gate, persistent callback idempotency. |
| ZIP / Flutter / Android | `src/utils/zip-guard.js`, `src/services/flutter/local-builder.js`, `src/services/build-worker.js` | Shared ZIP entry guard, upload signing boundary, repository signing allow-list and Android ZIP/manifest-path checks. Signing/package ID is not cryptographically verified. |
| GitHub | `src/services/github/client.js`, `src/config/env.js` | API response cap, artifact stream cap and timeout cleanup; configurable `GITHUB_ARTIFACT_MAX_BYTES`. |
| AI | `src/services/ai/autofix.js`, `src/services/ai/providers.js`, `src/bot/bot.js`, `src/services/build-worker.js`, `worker.js`, `index.js` | Dart patch allow-list; redacted source/build logs and persisted AI result summaries; provider response cap, redirect rejection and redacted errors; notification redaction. Provider E2E not run. |
| Database / licensing | `src/database/index.js`, `src/database/schema.sql`, `src/services/license/license.js` | Schema v7 additive tables, consistent pre-v7 snapshot, license role baseline restoration. |
| Queue / SSE | `src/queue/queue.js`, `src/web/routes/api.js` | Bounded per-job logs; owner-scoped SQL SSE cursor so other users' events cannot advance the caller's cursor. |
| Web / API / UI | `src/web/routes/api.js`, `src/middleware/security.js`, `views/dashboard.html` | Owner/Admin-only user enumeration, redacted settings, upload cleanup, double-submit protection and tested role/CSRF behavior. |
| Installer safety | `install_flutter.sh` | Removed destructive SDK-tools directory deletion; unsafe repair condition now fails with operator guidance. |
| Tests and audit | `tests/core.test.js`, `scripts/audit.js`, `docs/*.md` | 31 local tests; JS/inline JS/shell/JSON syntax checks; baseline, feature, dependency, final audit, testing and rollback evidence. |

No source original was overwritten in the upload archive. Work was carried out in the separate working copy used to produce the V7 release.
