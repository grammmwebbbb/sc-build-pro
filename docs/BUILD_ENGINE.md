# V7 Build Engine

## Sources and outputs

| Job kind | Source | Execution path | Output contract |
|---|---|---|---|
| `flutter_build` | Validated public GitHub repository URL | Shallow clone and local Flutter/Gradle | Debug APK, Release APK or AAB, subject to toolchain availability |
| `flutter_zip_build` | Uploaded Flutter ZIP | Bounded disk upload, ZIP metadata guard, project root selection, local Flutter build | Debug APK, Release APK or AAB, subject to toolchain availability |
| `github_actions_build` | Configured GitHub repository/workflow | Dispatch, correlate run, poll, download artifact ZIP | Workflow artifact ZIP; not relabeled as local APK |
| `web2apk` | HTTPS URL and optional icon | Generate Flutter WebView project and build locally or use configured workflow | APK/AAB when a real compatible build completes |

A repository URL is not silently substituted with the globally configured GitHub Actions repository.

## Local build flow

1. Validate repository URL or uploaded ZIP file.
2. Create private workspace and clone or extract source.
3. Validate the project root and expected `pubspec.yaml`.
4. Validate build mode and app/package metadata.
5. Configure Android signing only when the source is trusted and the operator explicitly configured signing. Uploaded ZIP builds are not passed the operator keystore. Repository-based signing requires the repository to match `ANDROID_TRUSTED_SIGNING_REPOS`.
6. Apply bounded Gradle memory/worker settings while retaining unrelated project properties.
7. Run Flutter dependency resolution and the requested build with a deadline, filtered child environment and bounded logs.
8. Verify output existence/minimum size; APK/AAB must be ZIP-readable and include the expected Android manifest path; then copy to private artifact storage.
9. Worker repeats a final existence/size check before `succeeded`.

The current validator does **not** verify APK/AAB cryptographic signatures, signer certificate, application ID or whether a release APK is signed with the intended production key. Run Android build-tool verification independently before distribution.

## ZIP intake guard

`src/utils/zip-guard.js` rejects traversal/absolute paths, Windows drive paths, path normalization changes, symlinks, encrypted entries, duplicate/case-colliding paths, file-directory collisions, extreme entry counts, large per-entry/aggregate expansion and extreme compression ratios. The HTTP ZIP upload is capped at 100 MB. Default ZIP metadata limits are 10,000 entries, 150 MB per expanded entry, 500 MB total expansion and 250:1 compression ratio.

The extractor still uses `adm-zip`. Metadata checks do not make extraction constant-memory; keep limits conservative and perform builds on an isolated host with adequate RAM/disk.

## ARM64 / PRoot tuning

Defaults remain conservative: queue concurrency 1, Gradle heap 1024 MB, Gradle workers 1, no daemon/parallel Gradle mode, VFS watching disabled and Kotlin in-process. The default build timeout is 60 minutes and can be configured up to 120 minutes. These settings reduce concurrency pressure but do not prevent Android low-memory kills or PRoot process eviction.

## GitHub Actions

Configure `GITHUB_TOKEN`, owner/repository/workflow/branch and separate `GITHUB_GENETIK_*` values when using the corresponding feature. Workflow files must support `workflow_dispatch`, accept the existing build inputs, and publish an artifact for the matching run. GitHub run correlation uses dispatch window, workflow event, branch and prior maximum run ID; ambiguous candidates are rejected.

API response bodies are capped at 2 MiB. Artifact streams are capped by `GITHUB_ARTIFACT_MAX_BYTES` (default 512 MiB, configurable 1 MiB–2 GiB) and time out after a bounded interval. The downloaded archive is tested with `unzip -t` by the integration path. A live workflow and its permission scopes were not included or tested in this source audit.

## Queue lifecycle

See [`ARCHITECTURE.md`](ARCHITECTURE.md). A worker crash converts `running` to `failed` with `WORKER_INTERRUPTED`, not auto-retry. A cancellation is represented by a flag while the persisted status remains `running` until the worker acknowledges it. Inspect orphan processes before retry.

## Classification of failures

- **Validation:** malformed repository/branch/workflow, invalid ZIP/project root, unsupported mode or invalid app/package metadata.
- **Toolchain:** Flutter, Java, SDK, NDK, Gradle missing or licenses not accepted.
- **Dependency:** Flutter pub/Maven/Gradle resolution failure.
- **Resource:** OOM, disk full, Android background kill or PRoot limitation.
- **Cancellation/timeout:** operator cancellation or build deadline.
- **Artifact:** missing/too-small file, invalid ZIP container or absent expected manifest path.
- **Integration:** GitHub workflow, dispatch correlation or artifact download failure.
