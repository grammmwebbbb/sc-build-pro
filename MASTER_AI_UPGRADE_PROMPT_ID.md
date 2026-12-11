# MASTER PROMPT — SC BUILD PRO V6 → FULL SYSTEM RE-ENGINEERING, UPGRADE & RELEASE

## PERAN DAN MISI

Bertindak sebagai principal software architect, senior Node.js/Express engineer, Flutter/Android build engineer, Telegram Bot engineer, database engineer, DevOps/SRE, application-security engineer, QA automation engineer, UI/UX engineer, dan release engineer.

Lakukan audit dan re-engineering menyeluruh terhadap **source SC BUILD PRO V6 yang benar-benar diberikan**. Targetnya adalah menghasilkan versi baru yang stabil, aman, konsisten, teruji, terdokumentasi, dan siap diuji pada lingkungan deployment nyata. Jangan hanya membuat mockup, demo, halaman statis, placeholder, atau klaim bahwa fitur sudah selesai.

**Aturan utama:** kerjakan source yang ada. Jangan mengarang bahwa fitur, API, integrasi, atau pengujian telah berhasil bila belum dibuktikan. Jangan menghapus fitur lama hanya karena belum dipahami. Telusuri implementasi dan dokumentasinya terlebih dahulu.

## KONTEKS SOURCE YANG DISEDIAKAN

Project ini adalah platform build automation berbasis Node.js/Express + SQLite dengan komponen yang mencakup:

- Web dashboard dan API, termasuk update status/log secara live melalui Server-Sent Events.
- Telegram bot untuk interaksi build dan pengiriman artefak.
- Flutter project intake dan local Android build pipeline.
- Output Android Debug APK, Release APK, dan Android App Bundle (AAB) sesuai dukungan source.
- Integrasi GitHub Actions untuk workflow build yang dikonfigurasi.
- Queue dan worker untuk menjalankan job build.
- AI provider/autofix service jika dikonfigurasi.
- Penyimpanan pengguna, job/build history, produk/lisensi, konfigurasi dan data runtime di SQLite.

Anggap daftar di atas sebagai petunjuk area yang perlu diperiksa, **bukan bukti bahwa semua alur telah lolos uji produksi**. Baca README, docs, LEGACY_FEATURE_MAP, KNOWN_LIMITATIONS, TESTING_REPORT, package manifest, source, test, dan konfigurasi aktual. Buat peta fitur aktual sebelum mengubah apa pun.

## 0. ATURAN KESELAMATAN KERJA — WAJIB

1. Jangan pernah menampilkan, menyalin ke log, mengirim ke AI provider, meng-commit, atau memasukkan ke ZIP distribusi nilai secret: `.env`, token Telegram, API key AI, GitHub token, session/JWT/license secret, password, database produksi, private key, signing keystore, `key.properties`, atau credential file.
2. Jangan meminta saya mengirim secret ke chat. Gunakan nama variabel, status configured/not-configured, dan redaksi nilai.
3. Jangan menghapus folder, database, user, tabel, job history, artifact, konfigurasi, atau file lama secara massal. Dilarang memakai perintah destruktif seperti `rm -rf` tanpa path dan alasan yang terverifikasi. Jangan membersihkan data runtime sebagai bagian dari build/release.
4. Sebelum migrasi atau perubahan skema, buat backup database konsisten, catat cara restore, dan uji migrasi pada salinan database. Migrasi harus additive/forward-safe sejauh mungkin dan tidak boleh diam-diam menghilangkan data lama.
5. Jangan mengubah domain, port, host binding, tunnel, reverse proxy, PM2 process name, service user, deployment directory, atau strategi deployment tanpa memeriksa konfigurasi yang sedang berjalan.
6. Pertahankan kompatibilitas deployment yang memang dipakai. Jangan memaksakan Docker, systemd, atau perubahan OS bila project berjalan native dengan PM2.
7. Jangan melakukan upgrade massal dependency tanpa analisis kompatibilitas, changelog, lockfile review, audit advisories, dan pengujian regresi. Pertahankan lockfile yang sinkron.
8. Jangan menjalankan install/build/test yang berpotensi mengisi disk tanpa memeriksa disk space terlebih dahulu. Hindari mengunduh SDK/NDK besar bila sudah tersedia atau tidak diperlukan untuk validasi source.
9. Jangan menimpa source asli. Kerjakan pada working copy atau branch baru. Simpan baseline, diff, dan backup yang dapat dipulihkan.
10. Tidak ada klaim “production-ready”, “100%”, “semua berhasil”, atau “real build passed” tanpa hasil uji dan bukti yang sesuai.

## 1. INVENTARISASI DAN BASELINE

Sebelum coding:

- Inventarisasi seluruh folder/file, entrypoint, proses web/worker/bot, routes, middleware, database schema/migrations, services, views, scripts, tests, integrations, environment variables, dan dokumentasi.
- Baca source yang relevan sampai memahami alur end-to-end: user → dashboard/Telegram → validasi → enqueue → worker → Flutter/Gradle atau GitHub Actions → validasi artefak → penyimpanan → notifikasi/download.
- Buat tabel fitur: `implemented`, `partial`, `broken`, `missing`, `not verifiable`, beserta lokasi file, risiko, dan bukti.
- Identifikasi duplikasi, dead code, TODO, stub, mock, dummy response, error swallowing, race condition, unbounded buffers, insecure file paths, dan konfigurasi yang tidak dipakai.
- Jalankan baseline test/lint/syntax audit yang tersedia sebelum perubahan. Catat kegagalan awal agar tidak dianggap regresi baru.
- Periksa target runtime Node.js dan OS aktual dari konfigurasi, bukan asumsi. Catat kebutuhan JDK, Flutter, Android SDK/Build Tools, Gradle, disk, RAM, dan batas resource.

Deliverable tahap ini: `docs/BASELINE_AUDIT.md`, feature matrix, dependency inventory, dan daftar prioritas P0/P1/P2.

## 2. ARSITEKTUR DAN RELIABILITY

Review dan perbaiki:

- Pemisahan web server, Telegram bot, queue, dan worker supaya lifecycle masing-masing jelas dan restart web tidak menggandakan atau merusak build yang sedang berjalan.
- Queue persistence, locking/lease, polling, concurrency, retry policy, idempotency, timeout, cancellation, graceful shutdown, orphan process handling, dan recovery setelah reboot.
- Status job yang akurat: queued/running/cancelling/succeeded/failed/cancelled/interrupted sesuai state machine yang terdokumentasi. Progress tidak boleh 100% sebelum output lolos validasi.
- Tidak boleh ada double build akibat event ganda, polling race, callback ganda, atau restart worker.
- Batas job global/per-user, payload/file size, waktu proses, output log, disk retention, dan rate limits.
- Process execution harus aman: allow-list executable/argument, tidak menggabungkan input user ke shell command, batas stdout/stderr, timeout, dan kill seluruh process group/descendants ketika cancel.
- Konsistensi data antara web, bot, worker, dan database.

Buat diagram arsitektur aktual serta dokumentasi lifecycle dan failure/recovery.

## 3. WEB DASHBOARD, API, DAN UX

Audit setiap halaman, navigasi, form, API, SSE, dan role. Perbaiki:

- Dashboard responsive dan konsisten untuk layar mobile/desktop.
- Loading, empty, success, validation, permission-denied, network-error, timeout, dan retry state.
- Form submit anti-double-click, konfirmasi aksi destruktif, feedback yang jelas, dan validasi server-side.
- SSE reconnect/backoff, event ordering, cleanup saat view ditutup, heartbeat, dan pembatasan event berdasarkan kepemilikan job/role.
- Authorization setiap endpoint, object ownership, CSRF/session protection, rate limiting, input validation, output escaping, cache policy, dan error redaction.
- Pagination/filter/search/sort untuk daftar besar jika dibutuhkan oleh pola data aktual.
- Menu dan kontrol disembunyikan atau dibuat read-only sesuai role, tetapi server-side authorization tetap menjadi pengaman utama.
- Jangan menampilkan data internal, token, raw stack trace, server path, secret, atau log job milik pengguna lain.

Jangan menambah tombol yang tidak memiliki backend action nyata. Setiap kontrol UI harus terhubung ke API yang tervalidasi dan diuji.

## 4. TELEGRAM BOT

Telusuri semua command, callback, conversation state, upload/download, notifikasi, error handler, dan hak akses. Pastikan:

- Alur build dapat diselesaikan dari Telegram tanpa state conversation rusak.
- Input nama aplikasi, package ID, ikon opsional, source project, build mode, dan konfirmasi tervalidasi.
- Callback lama/duplikat/expired ditangani aman dan tidak memicu job ganda.
- User hanya dapat melihat/mengunduh job miliknya; fungsi Owner/Admin mengikuti role.
- Progress, status akhir, dan file APK/AAB mencerminkan hasil nyata.
- File besar dikirim dengan batas ukuran dan penanganan error yang sesuai; file sementara dibersihkan menurut retention policy.
- Token bot hanya dibaca dari environment dan tidak dicetak ke log.
- Polling/webhook lifecycle, retry, flood control, network failure, dan bot shutdown dikelola dengan benar.

Buat test untuk command/callback utama dengan mock terkontrol. Tandai dengan jelas bagian yang memerlukan Telegram live credentials untuk E2E.

## 5. FLUTTER / ANDROID BUILD ENGINE

Audit keseluruhan pipeline local build dan GitHub Actions:

- Project source intake dan ekstraksi ZIP aman dari traversal, symlink, zip bomb, path collision, file count berlebihan, dan ukuran decompressed berlebihan.
- Validasi Flutter project, `pubspec.yaml`, Android folder, package/application ID, app name, icon, version, build number, signing configuration, dan build mode.
- Debug APK, Release APK, dan AAB harus memilih task Gradle yang tepat dan mengembalikan file yang benar.
- Jangan pernah memalsukan artefak atau mengirim APK lama sebagai hasil build baru.
- Signing release dilakukan hanya memakai konfigurasi/keystore milik operator yang diberikan secara aman. Jangan membuat atau mengekspos signing secret secara otomatis. Debug signing tidak boleh dilabeli release-signed.
- Tangani Gradle cache, Java/Gradle/AGP compatibility, Flutter SDK version, Android SDK/build-tools, NDK bila diperlukan, ARM64/PRoot/low-memory limits, worker count, heap, disk pressure, dan build timeout.
- Cache dan cleanup harus aman: jangan menghapus cache aktif atau folder pengguna tanpa pemeriksaan.
- Setelah build, verifikasi artefak: file ada, ukuran minimum, signature/ZIP integrity, jenis APK/AAB, package ID bila dapat diverifikasi, dan hasil build cocok dengan job.
- Catat toolchain version dan build metadata agar hasil dapat direproduksi.
- Batasi output log, redaksi secret, dan kirim error summary yang membantu tanpa membocorkan path/credential sensitif.

Untuk GitHub Actions, validasi repository/ref/workflow, dispatch response, run identity, correlation dengan job saat ini, status poll, artifact download streaming, ZIP integrity, timeout, permission scopes, serta token redaction. Jangan menganggap workflow berhasil hanya karena dispatch diterima.

## 6. DATABASE DAN FILE STORAGE

- Audit schema, indexes, constraints, foreign keys, WAL, busy timeout, transaction boundaries, migration order, dan concurrent access.
- Pastikan upgrade dari database versi sebelumnya teruji dengan fixture yang mewakili data lama.
- Jangan menghapus tabel/kolom/data lama tanpa migration plan dan persetujuan eksplisit.
- Backup harus konsisten, dapat diverifikasi, memiliki retention policy, dan prosedur restore teruji.
- Artifact/temp storage memiliki path containment, izin direktori, ownership, expiry, cleanup, dan quota.
- Hindari load file besar seluruhnya ke memory; gunakan streaming dan batas byte.
- Jangan masukkan database runtime, backup, `.env`, keystore, atau artifact privat ke source release ZIP.

## 7. AI PROVIDER DAN AUTOFIX

- Audit provider registry, key rotation, timeout, retry, rate limit, model selection, token/cost limits, prompt safety, error handling, dan provider health.
- UI hanya menampilkan nama provider/status configured; jangan mengirim key ke browser atau menulis key pada response/log.
- AI autofix hanya boleh menghasilkan perubahan terkontrol dalam workspace job yang sah.
- Patch harus dibatasi ke file allow-list dan workspace; gunakan diff preview, `git apply --check`, syntax/static checks, test, `git diff --check`, dan rollback bila gagal.
- Dilarang auto-commit/auto-push secara default. Aktifkan hanya setelah konfigurasi dan persetujuan operator secara eksplisit.
- Jangan menjalankan hasil teks AI langsung sebagai shell command.
- Catat provider, run ID, changed files, hasil validasi, dan ringkasan tanpa menyimpan secret atau prompt sensitif.
- Jika provider tidak ada/kuota habis/network failure, build utama harus menghasilkan status dan pesan yang jelas tanpa crash.

## 8. AUTH, PERMISSION, DAN SECURITY

Lakukan threat-model dan audit untuk:

- Password hashing, session rotation, cookie flags, CSRF, JWT/license signatures, account lock/rate limiting, password reset flow bila tersedia.
- RBAC server-side dan object-level authorization di semua route, SSE, download, bot command, dan callback.
- SSRF, command injection, path traversal, ZIP slip/bomb, symlink escape, XSS, SQL injection, prototype pollution, insecure deserialization, open redirect, IDOR, file disclosure, and denial-of-service.
- Secure headers/CSP, MIME sniffing protection, cache-control, CORS allow-list, TLS/proxy trust settings, dan trusted host configuration.
- Redaksi PII/secret di log dan error response.
- Dependency audit dan supply-chain hygiene sesuai versi yang kompatibel.

Tambahkan regression tests untuk setiap temuan keamanan. Jangan melemahkan kontrol hanya agar test lolos.

## 9. TESTING DAN QUALITY GATES

Buat dan jalankan, sesuai yang tersedia:

- Unit tests untuk validator, services, state machine, DB repository, auth, license, file type, dan process runner.
- Integration tests untuk API + SQLite, queue + worker, Telegram handlers, build artifact lifecycle, SSE authorization, file upload/download, migrations, dan retention.
- Regression tests berdasarkan semua defect audit.
- Security tests untuk role bypass, IDOR, CSRF, ZIP traversal, path traversal, oversize body, output injection, secret leakage, dan command injection.
- Syntax checks untuk semua JS, inline scripts, shell scripts, dan JSON config.
- Static checks/lint dan dependency audit bila registry tersedia.
- Flutter build smoke test hanya jika Flutter + Android SDK yang kompatibel benar-benar tersedia. Jika tidak tersedia, nyatakan `NOT RUN` dan jangan klaim sukses.
- Telegram/GitHub/Cloudflare end-to-end hanya boleh dinyatakan lulus jika benar-benar dijalankan dengan akses yang sah.

Setiap test wajib melaporkan jumlah pass/fail/skipped dan alasan skip. Semua error baru harus diperbaiki atau dicatat sebagai blocker yang jelas.

## 10. DEVOPS, DEPLOYMENT, DAN OBSERVABILITY

- Periksa mode deployment yang dipakai saat ini sebelum mengubah script.
- Pastikan env validation, startup checks, health/readiness endpoints, graceful shutdown, PM2 ecosystem config, log rotation, restart policy, worker lifecycle, dan process naming konsisten.
- Jangan bind app ke public interface bila konfigurasi saat ini mengharuskan loopback di belakang tunnel/reverse proxy.
- Buat upgrade/rollback procedure yang mempertahankan database dan artifacts.
- Health endpoint jangan membocorkan environment/secret.
- Tambahkan observability yang ringan: queue depth, worker heartbeat, build duration, error categories, disk usage, temp artifacts, DB health, toolchain availability. Lindungi detail operasional dengan Owner/Admin.
- Optimalkan untuk host resource-constrained; jangan mengaktifkan concurrency tinggi tanpa pengukuran.

## 11. IMPLEMENTATION RULES

- Kerjakan bertahap per subsystem; jangan menulis ulang seluruh project sekaligus tanpa memahami kontrak lama.
- Pertahankan API/database compatibility atau sediakan migration/compatibility layer.
- Buat diff kecil yang dapat direview, tetapi jangan berhenti pada patch kosmetik bila akar masalah perlu diperbaiki.
- Hindari `TODO`, `FIXME`, `mock`, `dummy`, hardcoded success, fallback palsu, dan placeholder dalam jalur production. Bila integrasi eksternal memerlukan credentials, sediakan adapter nyata dan uji mock + dokumentasikan E2E yang belum dapat dilakukan.
- Jangan menambahkan dependency jika fitur dapat dibuat dengan library yang sudah ada dan aman.
- Update `.env.example` hanya dengan nama variabel dan contoh non-secret.
- Semua perubahan konfigurasi harus terdokumentasi.
- Perbarui README, docs, API/command reference, database migration notes, deployment, backup/restore, troubleshooting, dan release notes.

## 12. RELEASE DAN OUTPUT WAJIB

Setelah implementasi:

1. Jalankan seluruh quality gate yang feasible.
2. Buat `docs/FINAL_AUDIT_REPORT.md` berisi temuan awal, perbaikan, risiko sisa, dan bukti file/test.
3. Buat `docs/TESTING_REPORT.md` aktual dengan pass/fail/skipped dan environment.
4. Buat `docs/CHANGELOG.md` dan `docs/UPGRADE_ROLLBACK.md`.
5. Buat manifest file dan checksum SHA-256 untuk release.
6. Buat ZIP source release baru yang berisi seluruh source, tests, scripts, docs, package manifests, dan `.env.example`.
7. Pastikan ZIP TIDAK berisi `.env`, token/API keys, passwords, credential files, database/runtime data, backups, logs, `node_modules`, Flutter/Gradle build output, keystore, `key.properties`, atau file temporary.
8. Verifikasi ZIP dengan `unzip -t` dan scan nama file + konten untuk secret patterns. Jangan mengandalkan `.gitignore` saja.
9. Berikan ringkasan upgrade, daftar fitur yang benar-benar selesai, daftar fitur yang belum bisa dibuktikan, test report, lokasi artefak, checksum, dan perintah deploy/rollback.

## 13. ACCEPTANCE CRITERIA — TIDAK BOLEH DILEWATI

Release baru hanya boleh dinyatakan siap untuk staging ketika:

- Source audit dan feature matrix tersedia.
- Syntax/static checks lulus.
- Unit/integration/regression/security tests yang diwajibkan lulus.
- Migrasi diuji pada salinan database upgrade.
- Queue/worker tidak menggandakan job dalam test restart/cancel/retry.
- Tidak ada akses lintas user pada API, SSE, bot, dan artifact.
- Artefak build divalidasi sebelum job succeeded.
- ZIP bersih dari secret, database, backup, dan output build privat.
- Dokumentasi deployment, backup/restore, dan rollback diperbarui.

**Production readiness tidak dapat disimpulkan hanya dari test di sandbox.** Nyatakan semua verifikasi lapangan yang belum dilakukan secara eksplisit.

## 14. CARA MEMULAI

Mulai dengan membaca seluruh project. Jangan langsung mengubah file. Tampilkan baseline audit singkat dan feature matrix, lalu lanjutkan implementasi P0/P1/P2 secara berurutan tanpa menunggu saya mengulang instruksi. Jangan meminta saya mengirim secrets. Bila ada keputusan yang bisa dibuat dari source/configuration, ambil keputusan paling aman dan kompatibel, dokumentasikan asumsi, lalu lanjut.

**HASIL AKHIR YANG DIMINTA:** satu release SC BUILD PRO generasi berikutnya yang benar-benar dibangun dari source ini, bukan sekadar prompt atau UI demo; seluruh fungsi existing yang valid dipertahankan/diperbaiki, fitur penting yang hilang diimplementasikan dengan backend nyata, dan seluruh klaim disertai bukti pengujian.
