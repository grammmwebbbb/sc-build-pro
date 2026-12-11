'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { config } = require('../config/env');

let singleton;
function openDatabase(databasePath = config.databasePath) {
  if (singleton && databasePath === config.databasePath) return singleton;
  fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(databasePath), 0o700); } catch {}
  let db;
  try {
    const BetterSqlite3 = require('better-sqlite3');
    db = new BetterSqlite3(databasePath, { timeout: 10000 });
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 10000');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !error.message.includes('better-sqlite3')) throw error;
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(databasePath, { timeout: 10000 });
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=10000;');
    db.pragma = (statement) => db.prepare(`PRAGMA ${statement}`).get();
    db.backup = async destination => require('node:sqlite').backup(db, destination);
    db.close = db.close.bind(db);
  }
  db.exec('PRAGMA foreign_keys=ON;');
  try { fs.chmodSync(databasePath, 0o600); } catch {}
  if (databasePath === config.databasePath) singleton = db;
  return db;
}
function closeDatabase() {
  if (singleton) { singleton.close(); singleton = undefined; }
}
module.exports = { openDatabase, closeDatabase };
