'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { openDatabase } = require('./connection');


function backupBeforeSchemaUpgrade(db, targetVersion = 7) {
  const main = db.prepare('PRAGMA database_list').all().find(row => row.name === 'main');
  const databaseFile = main?.file;
  if (!databaseFile || databaseFile === ':memory:' || !fs.existsSync(databaseFile)) return null;
  const stat = fs.statSync(databaseFile);
  if (!stat.size) return null;
  const backupPath = `${databaseFile}.pre-v${targetVersion}-${process.pid}-${crypto.randomUUID()}.sqlite`;
  const escaped = backupPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}'`);
  const backupStat = fs.statSync(backupPath);
  if (!backupStat.isFile() || backupStat.size < 100) {
    try { fs.unlinkSync(backupPath); } catch {}
    throw new Error(`Database pre-migration backup verification failed for schema v${targetVersion}`);
  }
  try { fs.chmodSync(backupPath, 0o600); } catch {}
  return backupPath;
}

function initializeDatabase(db = openDatabase()) {
  const versionRow = db.prepare('PRAGMA user_version').get();
  const currentVersion = Number(versionRow?.user_version || 0);
  if (currentVersion < 7) backupBeforeSchemaUpgrade(db, 7);
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  if (currentVersion < 6) {
    const columns = new Set(db.prepare('PRAGMA table_info(build_jobs)').all().map(column => column.name));
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!columns.has('cancel_requested')) db.exec('ALTER TABLE build_jobs ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1))');
      if (!columns.has('worker_pid')) db.exec('ALTER TABLE build_jobs ADD COLUMN worker_pid INTEGER');
      db.exec('CREATE TABLE IF NOT EXISTS worker_locks (name TEXT PRIMARY KEY, pid INTEGER NOT NULL, process_start_token TEXT NOT NULL, acquired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
      db.prepare('INSERT OR IGNORE INTO schema_migrations(version,name) VALUES(6,?)').run('isolated-worker-and-cancellation-state');
      db.exec('PRAGMA user_version=6');
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  } else {
    db.exec('CREATE TABLE IF NOT EXISTS worker_locks (name TEXT PRIMARY KEY, pid INTEGER NOT NULL, process_start_token TEXT NOT NULL, acquired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  }
  const latestVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0);
  if (latestVersion < 7) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS license_role_baselines (user_id TEXT PRIMARY KEY, baseline_role TEXT NOT NULL, applied_role TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      db.exec(`CREATE TABLE IF NOT EXISTS telegram_callback_receipts (callback_key TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
      db.exec('CREATE INDEX IF NOT EXISTS idx_telegram_callback_expiry ON telegram_callback_receipts(expires_at)');
      db.prepare('INSERT OR IGNORE INTO schema_migrations(version,name) VALUES(7,?)').run('license-role-baselines-and-idempotent-telegram-callbacks');
      db.exec('PRAGMA user_version=7');
      db.exec('COMMIT');
    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
  }
  db.prepare("INSERT OR IGNORE INTO app_stats(key,value) VALUES('build_success',0),('build_failed',0)").run();
  return db;
}
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}
module.exports = { initializeDatabase, transaction, backupBeforeSchemaUpgrade };
