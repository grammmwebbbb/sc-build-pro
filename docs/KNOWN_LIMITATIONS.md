# Known Limitations and Unverified Areas — V7

1. **No real Android build executed.** Flutter, Dart, Android SDK and Gradle were absent. APK/AAB output, signing and package identity remain unverified.
2. **No APK/AAB cryptographic signature check.** Current validation checks file size, ZIP integrity and expected manifest path. It does not verify package ID or signer certificate.
3. **Node 20 target not executed.** Source metadata requires Node >=20.3; local tests used Node 22.16.0.
4. **Production native SQLite driver not installed in test sandbox.** Tests used the Node built-in SQLite fallback; `better-sqlite3` native binary compatibility must be tested on target OS/architecture.
5. **GitHub workflow source was not supplied.** Inputs, permissions, workflow file, branch, artifact naming and retention are unverified. No live dispatch or artifact fetch was run.
6. **Telegram live integration was not tested.** No Bot API credentials were available; callback logic was unit-tested only.
7. **Termux/PRoot process survival is host-dependent.** PM2 cannot guarantee survival through Android process eviction or device reboot; no PM2 environment was available in the sandbox.
8. **Interrupted builds require operator inspection.** Jobs left running are marked failed with `WORKER_INTERRUPTED`, not auto-requeued. An orphan Flutter/Gradle process may survive a forcibly killed worker.
9. **Build code is still executable arbitrary code.** Environment filtering protects secrets from accidental inheritance but does not prevent same-UID reads or network access. Use a separate unprivileged OS identity or suitable VM/container sandbox.
10. **ZIP extraction uses `adm-zip`.** Metadata guards reject many dangerous archives, but extraction may still consume substantial memory. Keep upload/expanded size limits conservative.
11. **Web2APK enables JavaScript in WebView.** Only package trusted HTTPS sites; this is not a native website conversion or security sandbox.
12. **Photo-to-URL links are temporary and memory-indexed.** They do not survive web process restart or provide permanent CDN/object storage.
13. **Artifact retention is finite.** Metadata remains in SQLite; files expire according to retention settings.
14. **Legacy V5 parity remains incomplete / not verifiable.** The full V5 source was not supplied; documented compatibility gaps remain in old web routes, some callback flows, payment and legacy provider behavior.
15. **Payments are not a production settlement system.** QR/DANA settings and legacy callbacks do not implement gateway verification, reconciliation, payout or settlement.
16. **Dependency advisory state is unknown.** `npm audit` could not reach `registry.npmjs.org` due `EAI_AGAIN`; run it again on a connected host.
17. **Deployment and restore are not field-tested.** Existing PM2, tunnel, host binding, domain, port, process user and DB path were not accessible; use `UPGRADE_ROLLBACK.md` and inspect live configuration before rollout.
