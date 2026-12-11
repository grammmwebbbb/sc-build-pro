# V7 Architecture

## Runtime boundaries

```text
Browser / Telegram Bot API
          |
          v
    Express Web Process ------------------------------+
    - sessions / CSRF / RBAC                           |
    - dashboard / REST / SSE                           |
    - bounded uploads to private disk                  |
    - writes build_jobs in SQLite                      |
                                                       v
                                                SQLite database
                                                - job state/logs
                                                - users/licenses
                                                - session store
                                                - schema version 7
                                                - worker lease
                                                - callback receipts
                                                       ^
                                                       |
    Independent Build Worker --------------------------+
    - singleton worker lease and DB polling
    - local Flutter/Gradle build
    - explicit GitHub Actions dispatch/poll/download
    - Web2APK
    - validates artifact container/manifest entry
    - sends Telegram build result
```

The web process does not claim or execute queue jobs. `worker.js` owns the `build-worker` lease and claims queued rows. The queue polls SQLite while idle so a job inserted through the web process's connection becomes visible without process-local events.

## Module boundaries

- `src/config/env.js`: validated environment settings and bounded numeric settings.
- `src/database/`: SQLite connection, schema v7, additive migrations, pre-migration snapshot and legacy JSON import.
- `src/queue/queue.js`: persistent queue, lease, recovery, concurrency, retry, cancellation request, bounded logs and user-scoped log queries.
- `src/services/build-worker.js`: job-kind routing and final artifact existence/size check.
- `src/services/flutter/`: Flutter local builder, WebView project builder and ZIP modification utilities.
- `src/services/github/`: repository validation/clone, workflow dispatch/polling, bounded API responses and artifact download.
- `src/services/ai/`: provider registry, log slicing and scoped AI patch workflow.
- `src/services/temp-files.js`: expiring image links scoped to private upload storage.
- `src/web/`: Express app, auth, dashboard pages, REST API, artifact delivery and SSE.
- `src/bot/`: Telegram commands/callbacks, file handling, bounded rate limiting and persistent callback idempotency.
- `src/utils/child-process.js`: executable allow-list, shell-free argument execution, filtered child environment, bounded output, process-group termination.

## Job lifecycle and recovery

Persisted schema states are `queued`, `running`, `succeeded`, `failed`, and `cancelled`. A running cancellation is represented by `cancel_requested=1`, not by a separate `cancelling` status. On worker startup, any row left in `running` is set to `failed` with `WORKER_INTERRUPTED`; it is not automatically requeued. The database does not use a distinct `interrupted` status.

The worker atomically claims queued rows and stores its PID. A database-backed singleton lease prevents a second live worker. Retries are bounded and backoff is scheduled. A cancellation request sets the DB flag and aborts the worker's controller. A job is marked `succeeded` only after the worker returns an artifact path and checks for a file of minimum size. APK/AAB local outputs have ZIP integrity and expected manifest-path checks; cryptographic signer and package ID validation are not implemented.

A hard worker kill can leave a detached process tree behind; the next worker does not guess that it is safe to retry. An operator must inspect for orphan Flutter/Dart/Java/Gradle processes before the explicit retry action.

## Child process security boundary

Commands are started with `shell:false`, a binary allow-list, argument-array validation and process-group termination. Child environment variables come from a small allow-list for the build toolchain; server bot, session, JWT, GitHub and AI keys are not passed through the process environment by default. Output and log lines are bounded.

**This is not an OS sandbox.** Arbitrary Gradle scripts and Flutter plugins execute as the build worker's OS user and can still read files, processes, sockets and directories available to that user. Production staging must isolate the build worker with a separate unprivileged OS identity or suitable VM/container sandbox and job-scoped mounts; do not colocate unrelated production secrets with untrusted build code.

## Database / filesystem layout

- `data/`: SQLite database; directory private, DB file mode 0600.
- `backups/`: private database backups, excluded from release ZIP.
- `tmp/uploads/`: uploaded ZIPs/icons and temporary image files.
- `tmp/builds/`: per-job build workspaces.
- `tmp/artifacts/`: successful APK/AAB/ZIP outputs; private and pruned by retention.

These directories are not exposed through static middleware. Artifact routes enforce job ownership and resolved-path containment. Temporary photo URLs use opaque time-limited tokens stored in process memory and do not survive restart.

## Process model

`index.js` owns the web process and Telegram polling when configured. `worker.js` owns build queue execution and a non-polling Telegram API client for build result delivery. PM2 config declares the two existing apps; it is optional. The supplied default listener remains `127.0.0.1:3000` unless deployment environment overrides it. No deployment host settings are changed in this release.
