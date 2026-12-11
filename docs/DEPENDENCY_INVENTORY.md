# Dependency and Runtime Inventory

## Node package inventory

Package metadata: `sc-build-pro@7.0.0`; Node engine `>=20.3.0`; npm lockfile version 3; 300 package lock entries. The runtime dependency list is unchanged from the supplied V6 manifest; only the project package version metadata was advanced to 7.0.0.

| Dependency | Declared range | Purpose / review note |
|---|---:|---|
| `adm-zip` | `^0.5.16` | ZIP metadata and extraction/modification. Extraction may consume substantial memory; guarded entry metadata does not create an OS sandbox. |
| `better-sqlite3` | `^12.2.0` | Native SQLite driver, WAL and persistent data. Native binary compatibility must be checked on target Node/OS/architecture. |
| `dotenv` | `^16.6.1` | Environment file loading. `.env` is excluded from release packaging. |
| `express` | `^5.1.0` | HTTP server and routing. |
| `express-rate-limit` | `^8.0.1` | HTTP rate limiting. |
| `express-session` | `^1.18.2` | Session middleware. |
| `helmet` | `^8.1.0` | HTTP security headers. |
| `node-cron` | `^4.2.1` | Scheduled housekeeping / backup tasks. |
| `node-telegram-bot-api` | `^0.66.0` | Telegram Bot API client. |
| `sharp` | `^0.34.3` | Image processing / icon handling. |

There are no `devDependencies` in the supplied package manifest. The lockfile was retained and checked for package name/version/lockfile consistency. No broad dependency upgrade was performed.

## Audit execution

- `npm audit --package-lock-only --omit=dev --audit-level=high` was attempted once.
- It failed before obtaining advisory data because DNS lookup for `registry.npmjs.org` returned `EAI_AGAIN`.
- Therefore **dependency advisory status is unknown / NOT VERIFIED**. The failed request is not evidence of zero advisories.
- No dependency installation or network package download was performed as part of the local quality gate.

## Runtime requirements observed in source

- Node.js `>=20.3.0`; sandbox test runtime was Node `22.16.0`, not Node 20.
- Linux is expected for the `/proc` process identity and host monitoring paths.
- OpenJDK/JDK, Flutter SDK, Android command-line tools, platform tools/build tools and sometimes NDK are needed for local Android builds.
- PM2 is optional and appears in the supplied ecosystem config; no systemd/Docker deployment was imposed.
- The sandbox had OpenJDK `21.0.12` but no Flutter, Dart, Gradle, `sdkmanager`, ADB or PM2 executable.

Re-run dependency audit and native module install/build on the exact deployment OS, architecture and Node version before staging rollout.
