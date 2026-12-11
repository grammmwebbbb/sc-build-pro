# SC BUILD PRO V7.0.0 — Testing and QA Report

## Test environment

| Component | Observed |
|---|---|
| OS / architecture | Linux x86_64 container |
| Kernel | `6.18.64` |
| Node.js | `v22.16.0` |
| npm | `10.9.2` |
| Java | OpenJDK `21.0.12` |
| Flutter / Dart / Gradle | Not installed |
| Android SDK / `sdkmanager` / ADB | Not installed |
| PM2 | Not installed |
| Disk | approximately 30 GB free at inspection |
| Memory | approximately 4.7 GiB available at inspection |
| Database test driver | Node built-in `node:sqlite` fallback; production `better-sqlite3` not installed in sandbox |

`npm run check` did not require `npm ci`; the suite used the available built-in SQLite compatibility driver. A production `better-sqlite3` native binary installation was not tested.

## Final automated quality gate

Command:

```bash
npm run check
```

Result of final run:

| Check | Result |
|---|---:|
| JavaScript `.js/.cjs/.mjs` syntax | 39 files passed |
| Inline HTML JavaScript | 2 blocks passed |
| Shell syntax (`bash -n`) | 1 file passed |
| JSON parsing | 4 files passed |
| Unit/integration tests | 31 passed |
| Failed tests | 0 |
| Skipped tests | 0 |
| Audit findings | 0 |

Node emitted an experimental warning for the built-in SQLite API; it was a runtime warning, not a test failure.

## Test coverage summary

All 31 individual tests passed. The test cases are:

1. SQLite schema v7 initialization, WAL and worker fields.
2. Additive migration of a V5 fixture to v7, preservation of a build row and readable pre-migration backup.
3. Direct migration of a V6 fixture to v7, preservation of history and proof that the pre-upgrade backup remains schema v6.
4. Legacy JSON import and de-duplication of user, panel, product, premium and stats records.
5. Persistent queue concurrency and successful completion.
6. Cross-process worker discovery of jobs enqueued by the web process.
7. Exclusive worker lease across worker instances.
8. Interrupted job fail-closed behavior and explicit administrative retry.
9. License signature verification and tamper rejection.
10. Flutter and GitHub branch/workflow input validation.
11. AI log slicing bounds and error-prioritized selection.
12. Release signing configuration validation, restricted file permissions and one-time injection (not a signed APK).
13. Bounded Gradle memory and worker tuning.
14. Opaque temporary image URLs, expiration and local path containment.
15. Temporary image route MIME and upload-workspace restriction.
16. Image content detection by file signature.
17. Android artifact rejection when missing or not a ZIP container.
18. License revoke/expiry restoration of the captured role.
19. Preservation of operator role overrides after license revocation.
20. Child-process environment filtering and arbitrary override rejection.
21. Bounded Telegram rate limiter and callback state.
22. Persistent Telegram callback idempotency across helper recreation.
23. ZIP traversal, symlink, duplicate path and expansion-limit rejection.
24. AI autofix patch path allow-list.
25. Child-process output bounds, timeout and cancellation.
26. GitHub API response size limit.
27. Logger credential redaction.
28. Server role and CSRF middleware allow/deny behavior.
29. SSE owner-scoped cursor with interleaved users.
30. AI build-log sanitization before provider submission.
31. AI provider response-size limit and redirect rejection behavior.

`npm run check` invokes `node scripts/audit.js` followed by `node --test tests/*.test.js`.

## Not run / not verified

| Validation | Result | Reason |
|---|---|---|
| Node 20.x execution | NOT RUN | Only Node 22.16.0 installed. |
| `npm ci` / native `better-sqlite3` install | NOT RUN | Avoided network/dependency install; built-in SQLite fallback used for tests. |
| `npm audit` | NOT VERIFIED | Registry DNS failed with `EAI_AGAIN`; no advisory data returned. |
| Flutter `doctor` / Dart analysis | NOT RUN | Flutter and Dart executables absent. |
| Android Debug APK | NOT RUN | No Flutter/Android SDK/Gradle. |
| Android Release APK / AAB | NOT RUN | No Flutter/Android toolchain, keystore or signing verification. |
| `apksigner` / package ID inspection | NOT RUN | Android build tools absent; not part of current validator. |
| GitHub Actions dispatch / polling / artifact download | NOT RUN | No authorized live token/workflow; workflow source absent. |
| Telegram command/callback/upload/download E2E | NOT RUN | No live bot credentials. |
| Web browser / mobile dashboard E2E | NOT RUN | No browser automation environment/server deployment. |
| Cloudflare Tunnel / reverse proxy / TLS | NOT RUN | Existing host/network not accessible. |
| PM2 restart / process supervision | NOT RUN | PM2 absent; host process topology not inspected. |
| Production SQLite migration / restore | NOT RUN | User's actual production database not supplied; only synthetic fixture used. |
| Real untrusted build sandbox test | NOT RUN | OS-level isolation environment not provided. |

## Acceptance interpretation

Local source syntax/static quality checks and the 31-test suite pass. This does **not** satisfy the full staging acceptance criteria because real Android output, signed artifact identity, external integrations, production database restore, target runtime and OS-level build isolation remain unverified. Do not claim production readiness based on this sandbox report.
