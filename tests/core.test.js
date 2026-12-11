'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let openTestDatabase;
try {
  const BetterSqlite3 = require('better-sqlite3');
  openTestDatabase = file => new BetterSqlite3(file, { timeout: 10000 });
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND' || !error.message.includes('better-sqlite3')) throw error;
  const { DatabaseSync } = require('node:sqlite');
  openTestDatabase = file => new DatabaseSync(file, { timeout: 10000 });
}

const { initializeDatabase } = require('../src/database');
const { migrateLegacy } = require('../src/database/migrate');
const { PersistentQueue } = require('../src/queue/queue');
const { sliceBuildLog } = require('../src/services/ai/log-slicer');
const { validatePackageName, validateAppName, validateEndpoint, isValidHex } = require('../src/services/flutter/modifier');
const { LicenseService } = require('../src/services/license/license');
const { configureReleaseSigning, tuneGradleForConstrainedHost, validateAndroidArtifact } = require('../src/services/flutter/local-builder');
const { createTemporaryFileLink, resolveTemporaryFileLink } = require('../src/services/temp-files');
const { detectImageBuffer } = require('../src/utils/file-type');
const { runCommand, buildChildEnvironment } = require('../src/utils/child-process');
const { BoundedRateLimiter, CallbackGuard } = require('../src/bot/guards');
const { claimTelegramCallback } = require('../src/bot/callback-guard');
const { validateZipEntries } = require('../src/utils/zip-guard');
const { isAllowedAiPatchPath, getAiPatchPaths, sanitizeBuildLogForAi } = require('../src/services/ai/autofix');
const { validateBranch, validateWorkflow, readResponseText } = require('../src/services/github/client');
const logger = require('../src/utils/logger');
const { readProviderResponse } = require('../src/services/ai/providers');
const { requireRole, attachCsrf } = require('../src/middleware/security');

function testDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-build-test-'));
  const file = path.join(dir, 'test.sqlite');
  const db = openTestDatabase(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  if (typeof db.pragma !== 'function') db.pragma = statement => db.prepare(`PRAGMA ${statement}`).get();
  initializeDatabase(db);
  return {
    db, dir, file,
    openSecondConnection() {
      const second = openTestDatabase(file);
      second.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;');
      if (typeof second.pragma !== 'function') second.pragma = statement => second.prepare(`PRAGMA ${statement}`).get();
      return second;
    },
    close() { try { db.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); } }
  };
}

function waitForEvent(emitter, eventName, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { emitter.off(eventName, handler); reject(new Error(`Timed out waiting for ${eventName}`)); }, timeoutMs);
    timer.unref?.();
    const handler = value => { clearTimeout(timer); resolve(value); };
    emitter.once(eventName, handler);
  });
}

test('SQLite schema initializes with versioned V7 migrations, WAL and durable worker fields', () => {
  const fixture = testDb();
  try {
    const mode = fixture.db.prepare('PRAGMA journal_mode').get().journal_mode;
    assert.equal(String(mode).toLowerCase(), 'wal');
    assert.equal(fixture.db.prepare('PRAGMA user_version').get().user_version, 7);
    for (const table of ['telegram_users', 'panel_users', 'licenses', 'build_jobs', 'job_logs', 'web_sessions', 'migration_log', 'schema_migrations', 'worker_locks', 'license_role_baselines', 'telegram_callback_receipts']) {
      assert.ok(fixture.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table));
    }
    const columns = new Set(fixture.db.prepare('PRAGMA table_info(build_jobs)').all().map(row => row.name));
    assert.ok(columns.has('cancel_requested'));
    assert.ok(columns.has('worker_pid'));
    assert.ok(fixture.db.prepare('SELECT version FROM schema_migrations WHERE version=6').get());
    assert.ok(fixture.db.prepare('SELECT version FROM schema_migrations WHERE version=7').get());
  } finally { fixture.close(); }
});

test('V5 database migrates additively to V7 with a verified pre-migration backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-build-v5-migration-'));
  const db = openTestDatabase(path.join(dir, 'old.sqlite'));
  try {
    db.exec(`CREATE TABLE build_jobs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, chat_id TEXT, kind TEXT NOT NULL, payload_json TEXT NOT NULL,
      status TEXT NOT NULL, progress INTEGER NOT NULL DEFAULT 0, position_hint INTEGER NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 2, result_json TEXT,
      error_text TEXT, workspace TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      started_at TEXT, finished_at TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );`);
    db.prepare("INSERT INTO build_jobs(id,user_id,kind,payload_json,status) VALUES('v5-history','42','flutter_build','{}','succeeded')").run();
    initializeDatabase(db);
    const columns = new Set(db.prepare('PRAGMA table_info(build_jobs)').all().map(row => row.name));
    assert.ok(columns.has('cancel_requested'));
    assert.ok(columns.has('worker_pid'));
    assert.equal(db.prepare('SELECT status FROM build_jobs WHERE id=?').get('v5-history').status, 'succeeded');
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='license_role_baselines'").get());
    const backupName=fs.readdirSync(dir).find(name=>name.includes('.pre-v7-')&&name.endsWith('.sqlite'));
    assert.ok(backupName,'migration should leave a recoverable SQLite snapshot');
    const backup=openTestDatabase(path.join(dir,backupName));
    try { assert.equal(backup.prepare('SELECT status FROM build_jobs WHERE id=?').get('v5-history').status,'succeeded'); } finally { backup.close(); }
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('V6 database migrates additively to V7 with preserved history and a pre-upgrade snapshot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-build-v6-migration-'));
  const db = openTestDatabase(path.join(dir, 'old-v6.sqlite'));
  try {
    const schema = fs.readFileSync(path.join(__dirname, '..', 'src', 'database', 'schema.sql'), 'utf8');
    db.exec(schema);
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    db.prepare("INSERT INTO schema_migrations(version,name) VALUES(6,'isolated-worker-and-cancellation-state')").run();
    db.prepare("INSERT INTO build_jobs(id,user_id,kind,payload_json,status) VALUES('v6-history','42','flutter_build','{}','succeeded')").run();
    db.exec('PRAGMA user_version=6');

    initializeDatabase(db);

    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7);
    assert.equal(db.prepare('SELECT status FROM build_jobs WHERE id=?').get('v6-history').status, 'succeeded');
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='license_role_baselines'").get());
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='telegram_callback_receipts'").get());
    const backupName = fs.readdirSync(dir).find(name => name.includes('.pre-v7-') && name.endsWith('.sqlite'));
    assert.ok(backupName, 'V6 migration should leave a recoverable SQLite snapshot');
    const backup = openTestDatabase(path.join(dir, backupName));
    try {
      assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 6);
      assert.equal(backup.prepare('SELECT status FROM build_jobs WHERE id=?').get('v6-history').status, 'succeeded');
      assert.equal(backup.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='telegram_callback_receipts'").get(), undefined);
    } finally { backup.close(); }
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('legacy JSON migration imports and deduplicates users, panel accounts, products, premium and stats', () => {
  const fixture = testDb();
  try {
    const from = path.join(__dirname, 'fixtures', 'legacy');
    const report = migrateLegacy({ from, db: fixture.db });
    assert.equal(report.find(row => row.source === 'telegram_users').imported, 3);
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM telegram_users').get().n, 2);
    assert.equal(fixture.db.prepare('SELECT name FROM telegram_users WHERE user_id=?').get('100000001').name, 'Fixture One Updated');
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM products').get().n, 1);
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM panel_users').get().n, 1);
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM premium_users').get().n, 1);
    assert.equal(fixture.db.prepare("SELECT value FROM app_stats WHERE key='legacy_success'").get().value, 84);
    const second = migrateLegacy({ from, db: fixture.db });
    assert.ok(second.every(row => row.status === 'unchanged' || row.status === 'missing'));
  } finally { fixture.close(); }
});

test('persistent queue enforces worker concurrency and records successful completion', async () => {
  const fixture = testDb();
  let running = 0; let maxRunning = 0;
  const queue = new PersistentQueue({ db: fixture.db, concurrency: 1, worker: async ({ job, progress }) => {
    running++; maxRunning = Math.max(maxRunning, running);
    progress(50, 'half'); await new Promise(resolve => setTimeout(resolve, 30)); running--;
    return { id: job.id };
  } });
  try {
    const completed = waitForEvent(queue, 'completed', 4000);
    queue.start();
    const a = queue.enqueue({ userId: '101', kind: 'test', payload: {} });
    const b = queue.enqueue({ userId: '102', kind: 'test', payload: {} });
    assert.ok(a.position >= 1); assert.ok(b.position >= 1);
    await completed;
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(maxRunning, 1);
    assert.equal(queue.get(a.job.id).status, 'succeeded');
    assert.equal(queue.get(b.job.id).status, 'succeeded');
    assert.ok(queue.getLogs(a.job.id).length >= 2);
  } finally { await queue.stop(); fixture.close(); }
});

test('a running worker discovers jobs enqueued later by the separate web process', async () => {
  const fixture = testDb();
  const webDb = fixture.openSecondConnection();
  let ran = false;
  const workerQueue = new PersistentQueue({ db: fixture.db, worker: async ({ job }) => { ran = true; return { id: job.id }; } });
  const webQueue = new PersistentQueue({ db: webDb, worker: async () => { throw new Error('web process must never execute builds'); } });
  try {
    const completed = waitForEvent(workerQueue, 'completed', 5000);
    workerQueue.start();
    const queued = webQueue.enqueue({ userId: 'web-user', kind: 'test', payload: { createdBy: 'dashboard' } });
    await completed;
    assert.equal(ran, true);
    assert.equal(workerQueue.get(queued.job.id).status, 'succeeded');
  } finally { await workerQueue.stop(); webDb.close(); fixture.close(); }
});

test('worker lease prevents two worker instances from running concurrently', async () => {
  const fixture = testDb();
  const secondDb = fixture.openSecondConnection();
  const first = new PersistentQueue({ db: fixture.db, worker: async () => ({}) });
  const second = new PersistentQueue({ db: secondDb, worker: async () => ({}) });
  try {
    first.start();
    assert.throws(() => second.start(), /already running/);
    await first.stop();
    second.start();
    await second.stop();
  } finally { await first.stop(); await second.stop(); secondDb.close(); fixture.close(); }
});

test('interrupted jobs fail closed and require an explicit administrative retry', async () => {
  const fixture = testDb();
  const queue = new PersistentQueue({ db: fixture.db, worker: async ({ job }) => ({ retried: job.id }) });
  try {
    fixture.db.prepare("INSERT INTO build_jobs(id,user_id,kind,payload_json,status,attempt,max_attempts) VALUES('recover-me','1','test','{}','running',1,2)").run();
    const completed = waitForEvent(queue, 'completed');
    queue.start();
    assert.equal(queue.get('recover-me').status, 'failed');
    assert.match(queue.get('recover-me').error_text, /^WORKER_INTERRUPTED:/);
    assert.equal(queue.retry('recover-me', '1', false), false);
    assert.equal(queue.retry('recover-me', '1', true), true);
    await completed;
    assert.equal(queue.get('recover-me').status, 'succeeded');
  } finally { await queue.stop(); fixture.close(); }
});

test('license signatures verify and tampered data is rejected', () => {
  const fixture = testDb();
  try {
    fixture.db.prepare('INSERT INTO telegram_users(user_id,name,username) VALUES(?,?,?)').run('100000011', 'Test', 'test');
    const service = new LicenseService({ db: fixture.db, secret: 'test-license-secret-with-more-than-32-bytes' });
    const issued = service.issue({ userId: '100000011', role: 'Premium', days: 1, createdBy: 'test' });
    assert.equal(service.verify(issued.token).userId, '100000011');
    assert.throws(() => service.verify(`${issued.token.slice(0, -1)}x`), /signature|revoked/i);
  } finally { fixture.close(); }
});

test('Flutter validators and GitHub branch/workflow validation reject unsafe input', () => {
  assert.equal(validateAppName('My App'), 'My App');
  assert.equal(validatePackageName('com.example.app'), 'com.example.app');
  assert.equal(isValidHex('AABBCC'), true);
  assert.throws(() => validatePackageName('Com.Example'), /Package name/);
  assert.throws(() => validateAppName('<script>'), /App name/);
  assert.throws(() => validateEndpoint('http://remote.example'), /HTTPS/);
  assert.equal(validateBranch('feature/ui-rework'), 'feature/ui-rework');
  assert.equal(validateWorkflow('.github/workflows/build-android.yml'), '.github/workflows/build-android.yml');
  assert.throws(() => validateBranch('../main'), /branch/);
  assert.throws(() => validateWorkflow('../build.yml'), /workflow/);
});

test('smart log slicing prioritizes Gradle and Dart errors while respecting size', () => {
  const noisy = Array.from({ length: 1200 }, (_, index) => `dependency download log ${index}`).join('\n') + '\nFAILURE: Build failed with an exception.\nWhat went wrong: Could not resolve task.\nlib/main.dart:18:5: Error: Undefined name.';
  const sliced = sliceBuildLog(noisy, 1200, 2);
  assert.ok(sliced.length <= 1500);
  assert.match(sliced, /FAILURE: Build failed/);
  assert.match(sliced, /Undefined name/);
});

test('release signing config is validated, written with restrictive permissions and injected once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-signing-test-'));
  try {
    const appAndroid = path.join(dir, 'project', 'android', 'app');
    fs.mkdirSync(appAndroid, { recursive: true });
    fs.writeFileSync(path.join(appAndroid, 'build.gradle'), 'plugins { id "com.android.application" }\nandroid { }\n');
    const keystore = path.join(dir, 'release.jks'); fs.writeFileSync(keystore, Buffer.alloc(128, 7));
    const settings = { androidKeystorePath: keystore, androidKeystorePassword: 'pass word!42', androidKeyAlias: 'release-key', androidKeyPassword: 'pass=word!43' };
    const first = await configureReleaseSigning(path.join(dir, 'project'), settings);
    assert.equal(first.enabled, true);
    assert.equal(fs.statSync(first.propertiesPath).mode & 0o777, 0o600);
    const properties = fs.readFileSync(first.propertiesPath, 'utf8');
    assert.match(properties, /storePassword=pass\\ word\\!42/);
    assert.match(properties, /keyPassword=pass\\=word\\!43/);
    await configureReleaseSigning(path.join(dir, 'project'), settings);
    const gradle = fs.readFileSync(first.gradlePath, 'utf8');
    assert.equal(gradle.split('SC_BUILD_PRO_SIGNING_CONFIG').length - 1, 1);
    await assert.rejects(configureReleaseSigning(path.join(dir, 'project'), { ...settings, androidKeyPassword: '' }), /requires/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Gradle tuning applies bounded PRoot-friendly memory and worker settings', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-gradle-tune-'));
  try {
    const android = path.join(dir, 'android'); fs.mkdirSync(android);
    fs.writeFileSync(path.join(android, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx8g\ncustom.setting=true\norg.gradle.daemon=true\n');
    const result = await tuneGradleForConstrainedHost(dir);
    const contents = fs.readFileSync(path.join(android, 'gradle.properties'), 'utf8');
    assert.equal(result.workers, 1);
    assert.match(contents, /org\.gradle\.jvmargs=-Xmx\d+m/);
    assert.match(contents, /org\.gradle\.workers\.max=1/);
    assert.match(contents, /org\.gradle\.daemon=false/);
    assert.match(contents, /custom\.setting=true/);
    assert.doesNotMatch(contents, /-Xmx8g/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('temporary image links are opaque, time-limited and local-path-safe', async () => {
  const root = path.resolve('./tmp/uploads'); fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, `test-${Date.now()}-${Math.random().toString(16).slice(2)}.jpg`);
  const jpeg = Buffer.alloc(32); jpeg.set([0xff, 0xd8, 0xff]); fs.writeFileSync(file, jpeg);
  try {
    const token = await createTemporaryFileLink(file, { contentType: 'image/jpeg', fileName: 'photo.jpg' });
    assert.match(token, /^[A-Za-z0-9_-]{40,50}$/);
    const resolved = await resolveTemporaryFileLink(token);
    assert.equal(resolved.path, file);
    assert.equal(resolved.contentType, 'image/jpeg');
    assert.equal(resolved.fileName, 'photo.jpg');
    assert.equal(await resolveTemporaryFileLink('not-a-valid-share-token'), null);
  } finally { fs.rmSync(file, { force: true }); }
});

test('temporary image links reject non-image MIME types and paths outside the upload workspace', async () => {
  const root = path.resolve('./tmp/uploads'); fs.mkdirSync(root, { recursive: true });
  const inside = path.join(root, `test-safe-${Date.now()}.png`);
  const outside = path.join(os.tmpdir(), `test-outside-${Date.now()}.png`);
  const png = Buffer.alloc(32); Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(png); fs.writeFileSync(inside, png);
  fs.writeFileSync(outside, Buffer.from('outside'));
  try {
    await assert.rejects(createTemporaryFileLink(inside, { contentType: 'text/html' }), /MIME must match/);
    await assert.rejects(createTemporaryFileLink(outside, { contentType: 'image/png' }), /inside the upload workspace/);
  } finally { fs.rmSync(inside, { force: true }); fs.rmSync(outside, { force: true }); }
});

test('image content detection uses signatures rather than upload filenames', () => {
  const png = Buffer.alloc(32); Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(png);
  assert.deepEqual(detectImageBuffer(png), { mimeType: 'image/png', extension: 'png' });
  const jpeg = Buffer.alloc(32); jpeg.set([0xff,0xd8,0xff]);
  assert.equal(detectImageBuffer(jpeg).mimeType, 'image/jpeg');
  assert.throws(() => detectImageBuffer(Buffer.from('<svg><script>')), /Unsupported image format/);
});

test('Android artifact validator refuses a missing or non-ZIP artifact', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-artifact-test-'));
  const file = path.join(dir, 'fake.apk');
  try {
    await assert.rejects(validateAndroidArtifact(file), /missing or too small/);
    fs.writeFileSync(file, Buffer.alloc(2048, 0x41));
    await assert.rejects(validateAndroidArtifact(file), /ZIP container signature/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('license revocation and expiry restore the captured pre-license role', () => {
  const fixture=testDb();
  try {
    fixture.db.prepare("INSERT INTO telegram_users(user_id,role) VALUES('7001','Free'),('7002','Owner'),('7003','Free')").run();
    const service=new LicenseService({db:fixture.db,secret:'test-license-secret-'.padEnd(64,'x')});
    const first=service.issue({userId:'7001',role:'Premium',days:30});
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7001').role,'Premium');
    const second=service.issue({userId:'7001',role:'Admin',days:30});
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7001').role,'Admin');
    assert.equal(service.revoke(second.payload.id),true);
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7001').role,'Premium');
    assert.equal(service.revoke(first.payload.id),true);
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7001').role,'Free');
    service.issue({userId:'7002',role:'Premium',days:30});
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7002').role,'Owner');
    const expiring=service.issue({userId:'7003',role:'Admin',days:30});
    fixture.db.prepare('UPDATE licenses SET expires_at=1 WHERE id=?').run(expiring.payload.id);
    assert.equal(service.expireOverdue(),1);
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7003').role,'Free');
  } finally { fixture.close(); }
});

test('operator role overrides are preserved when a license is revoked', () => {
  const fixture=testDb();
  try {
    fixture.db.prepare("INSERT INTO telegram_users(user_id,role) VALUES('7101','Free')").run();
    const service=new LicenseService({db:fixture.db,secret:'test-license-secret-'.padEnd(64,'x')});
    const issued=service.issue({userId:'7101',role:'Premium',days:30});
    fixture.db.prepare("UPDATE telegram_users SET role='Reseller' WHERE user_id='7101'").run();
    service.revoke(issued.payload.id);
    assert.equal(fixture.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get('7101').role,'Reseller');
  } finally { fixture.close(); }
});

test('child process environment excludes application secrets and arbitrary overrides', () => {
  const env=buildChildEnvironment({PATH:'/bin',HOME:'/home/test',BOT_TOKEN:'hidden',SESSION_SECRET:'hidden',ANDROID_SDK_ROOT:'/sdk'}, {GITHUB_TOKEN:'also-hidden',JAVA_HOME:'/java'});
  assert.deepEqual(env,{PATH:'/bin',HOME:'/home/test',ANDROID_SDK_ROOT:'/sdk',JAVA_HOME:'/java'});
});

test('callback replay guard and bot rate limiter remain bounded', () => {
  let now=1000;
  const guard=new CallbackGuard({ttlMs:100,maxEntries:2,now:()=>now});
  const query={from:{id:1},message:{chat:{id:2},message_id:3},data:'github_actions_release'};
  assert.equal(guard.claim(query),true);
  assert.equal(guard.claim(query),false);
  now+=101;
  assert.equal(guard.claim(query),true);
  const limiter=new BoundedRateLimiter({windowMs:100,max:2,maxUsers:2,now:()=>now});
  assert.equal(limiter.allow('a'),true); assert.equal(limiter.allow('a'),true); assert.equal(limiter.allow('a'),false);
  limiter.allow('b'); limiter.allow('c');
  assert.ok(limiter.windows.size<=2);
});

test('Telegram build callback idempotency survives helper recreation and is stored in SQLite', () => {
  const fixture=testDb();
  try {
    const query={from:{id:77},message:{chat:{id:88},message_id:99},data:'github_actions_release'};
    assert.equal(claimTelegramCallback(fixture.db,query,{now:1000}),true);
    // Simulate a fresh bot process by issuing the same claim through the stateless helper again.
    assert.equal(claimTelegramCallback(fixture.db,query,{now:1001}),false);
    assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM telegram_callback_receipts').get().n,1);
    assert.equal(claimTelegramCallback(fixture.db,query,{now:1000+10*60*1000+1}),true);
  } finally { fixture.close(); }
});

test('ZIP validator blocks traversal, symlinks, duplicate paths and excessive expansion', () => {
  const entry=(entryName,size=10,compressedSize=10,attr=0,flags=0)=>({entryName,isDirectory:entryName.endsWith('/'),header:{size,compressedSize,attr,flags}});
  assert.deepEqual(validateZipEntries([entry('lib/main.dart')]),{entries:1,expandedBytes:10});
  assert.throws(()=>validateZipEntries([entry('../outside')]),/unsafe path/);
  assert.throws(()=>validateZipEntries([entry('lib/main.dart',10,10,(0xA000<<16))]),/symbolic links/);
  assert.throws(()=>validateZipEntries([entry('lib/main.dart'),entry('lib/main.dart')]),/duplicate/);
  assert.throws(()=>validateZipEntries([entry('big.bin',2*1024*1024,1)]),/compression ratio/);
});

test('AI autofix patch path allow-list rejects workspace and build-control files', () => {
  assert.equal(isAllowedAiPatchPath('lib/main.dart'),true);
  assert.equal(isAllowedAiPatchPath('test/widget_test.dart'),true);
  for(const name of ['android/app/build.gradle','pubspec.yaml','.env','lib/../../.env','lib/link.dart\\..\\.env','../outside.dart']) assert.equal(isAllowedAiPatchPath(name),false,name);
  assert.deepEqual(getAiPatchPaths('diff --git a/lib/main.dart b/lib/main.dart\n--- a/lib/main.dart\n+++ b/lib/main.dart\n'),['lib/main.dart']);
  assert.throws(()=>getAiPatchPaths('diff --git a/.env b/.env\n--- a/.env\n+++ b/.env\n'),/limited to existing Dart files/);
});

test('child process runner captures output and enforces timeout / cancellation', async () => {
  const good = await runCommand(process.execPath, ['-e', 'process.stdout.write("runner-ok\\n")'], { timeoutMs: 2000 });
  assert.match(good.output, /runner-ok/);
  const logged=[];
  await runCommand(process.execPath,['-e','for(let i=0;i<10000;i++)process.stdout.write("long-log-line-0123456789\\n")'],{timeoutMs:3000,maxOutputBytes:1024,maxLogBytes:1024,onLine:line=>logged.push(line)});
  assert.ok(logged.reduce((total,line)=>total+Buffer.byteLength(line),0)<1200,'callback log output should be bounded');
  await assert.rejects(runCommand(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { timeoutMs: 150 }), /timed out/);
  const controller = new AbortController();
  const pending = runCommand(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort(), 100).unref?.();
  await assert.rejects(pending, error => error.name === 'AbortError');
});


test('GitHub API response reader enforces declared and streamed byte limits', async () => {
  const normal = new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } });
  assert.equal(await readResponseText(normal, 128), '{"ok":true}');
  const tooLarge = new Response('x'.repeat(2048));
  await assert.rejects(() => readResponseText(tooLarge, 1024), error => error.code === 'GITHUB_RESPONSE_TOO_LARGE');
  const declaredTooLarge = new Response('small', { headers: { 'content-length': '2048' } });
  await assert.rejects(() => readResponseText(declaredTooLarge, 1024), error => error.code === 'GITHUB_RESPONSE_TOO_LARGE');
});

test('logger redacts common credential assignments and token formats', () => {
  const telegramToken = '123456789:' + 'abcdefghijklmnopqrstuvwxyzABCDEFGH';
  const githubToken = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz012345';
  const openAiToken = 'sk-' + 'abcdefghijklmnopqrstuvwxyz012345';
  const raw = `BOT_TOKEN=${telegramToken} SESSION_SECRET="session-value" ANDROID_KEYSTORE_PASSWORD=store-value Authorization: Bearer abc.def.ghi ${githubToken} ${openAiToken}`;
  const result = logger.redact(raw);
  for (const secret of [telegramToken, 'session-value', 'store-value', 'abc.def.ghi', githubToken, openAiToken]) assert.equal(result.includes(secret), false);
});

test('server role and CSRF middleware reject unauthorized mutations', () => {
  let status = 0; let payload = null; let nextCalled = false;
  const response = { status(code) { status = code; return this; }, json(value) { payload = value; return this; } };
  requireRole('Owner', 'Admin')({ authUser: { role: 'Premium' } }, response, () => { nextCalled = true; });
  assert.equal(status, 403); assert.equal(nextCalled, false); assert.equal(payload.error, 'Insufficient permissions');
  status = 0; payload = null; nextCalled = false;
  const csrfResponse = { status(code) { status = code; return this; }, json(value) { payload = value; return this; } };
  attachCsrf({ path: '/api/builds', method: 'POST', get: () => 'wrong-token', session: { csrfToken: 'expected-token' } }, csrfResponse, () => { nextCalled = true; });
  assert.equal(status, 403); assert.equal(nextCalled, false); assert.equal(payload.error, 'CSRF token mismatch');
  status = 0; payload = null; nextCalled = false;
  attachCsrf({ path: '/api/builds', method: 'POST', get: () => 'expected-token', session: { csrfToken: 'expected-token' } }, csrfResponse, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
});


test('SSE log cursor is scoped to the authenticated job owner without skipping their logs', () => {
  const fixture = testDb();
  const queue = new PersistentQueue({ db: fixture.db, worker: async () => ({}) });
  try {
    const ownA = queue.enqueue({ userId: 'panel-one', kind: 'test', payload: {} }).job;
    const other = queue.enqueue({ userId: 'panel-two', kind: 'test', payload: {} }).job;
    const ownB = queue.enqueue({ userId: 'panel-one', kind: 'test', payload: {} }).job;
    queue.writeLog(ownA.id, 'info', 'private one');
    queue.writeLog(other.id, 'info', 'private two');
    queue.writeLog(ownB.id, 'info', 'private three');
    const ownLogs = queue.getLatestLogs(0, 200, 'panel-one');
    assert.deepEqual(ownLogs.filter(row => row.message.startsWith('private ')).map(row => row.message), ['private one', 'private three']);
    assert.ok(ownLogs.every(row => row.userId === 'panel-one'));
    const after = ownLogs.at(-1).id;
    assert.deepEqual(queue.getLatestLogs(after, 200, 'panel-one'), []);
    assert.ok(queue.getLatestLogs(0, 200).some(row => row.userId === 'panel-two'));
  } finally { fixture.close(); }
});


test('AI build-log sanitization removes known credentials before provider submission', () => {
  const token = '123456789:' + 'abcdefghijklmnopqrstuvwxyzABCDEFGH';
  const sanitized = sanitizeBuildLogForAi(`Gradle failed BOT_TOKEN=${token} SESSION_SECRET=private-session`, 4096);
  assert.equal(sanitized.includes(token), false);
  assert.equal(sanitized.includes('private-session'), false);
  assert.match(sanitized, /REDACTED/);
});


test('AI provider response reader enforces both content-length and streamed size limits', async () => {
  const ok = new Response('{"ok":true}');
  assert.equal(await readProviderResponse(ok, 64), '{"ok":true}');
  await assert.rejects(() => readProviderResponse(new Response('x'.repeat(512)), 128), error => error.code === 'AI_RESPONSE_TOO_LARGE');
  await assert.rejects(() => readProviderResponse(new Response('tiny', { headers: { 'content-length': '512' } }), 128), error => error.code === 'AI_RESPONSE_TOO_LARGE');
});
