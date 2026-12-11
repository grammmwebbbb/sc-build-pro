'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { config } = require('../config/env');
const { initializeDatabase, transaction } = require('./index');
const { openDatabase } = require('./connection');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { throw new Error(`Cannot parse legacy JSON ${file}: ${error.message}`); }
}
function firstDefined(...values) { return values.find(value => value !== undefined && value !== null && value !== ''); }
function arrayFrom(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === 'object') return Object.entries(value).map(([key, item]) => item && typeof item === 'object' ? { key, ...item } : { key, value: item });
  return [];
}
function hashFile(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function findSource(root, candidates) { for (const candidate of candidates) { const file = path.join(root, candidate); if (fs.existsSync(file) && fs.statSync(file).isFile()) return file; } return null; }
function roleName(value) {
  const role = String(value || 'Free').toLowerCase();
  return ({ owner: 'Owner', admin: 'Admin', reseller: 'Reseller', premium: 'Premium', member: 'Free', free: 'Free' })[role] || 'Free';
}

function migrateLegacy({ from = config.legacyDataDir, db = openDatabase() } = {}) {
  initializeDatabase(db);
  const root = path.resolve(from);
  const sources = [
    { table: 'telegram_users', candidates: ['users.json', 'legacy-data/users.json'], type: 'telegram_users' },
    { table: 'stats', candidates: ['stats.json', 'legacy-data/stats.json'], type: 'stats' },
    { table: 'panel_users', candidates: ['data/user.json', 'user.json', 'legacy-data/data/user.json'], type: 'panel_users' },
    { table: 'products', candidates: ['data/products.json', 'products.json', 'legacy-data/data/products.json'], type: 'products' },
    { table: 'premium_users', candidates: ['data/premium.json', 'premium.json', 'legacy-data/data/premium.json'], type: 'premium_users' }
  ];
  const outcomes = [];
  for (const source of sources) {
    const file = findSource(root, source.candidates);
    if (!file) { outcomes.push({ source: source.type, status: 'missing', imported: 0 }); continue; }
    const digest = hashFile(file);
    const previous = db.prepare('SELECT digest FROM migration_log WHERE source=?').get(source.type);
    if (previous?.digest === digest) { outcomes.push({ source: source.type, status: 'unchanged', imported: 0 }); continue; }
    const data = readJson(file);
    let imported = 0;
    transaction(db, () => {
      if (source.type === 'telegram_users') {
        const stmt = db.prepare(`INSERT INTO telegram_users(user_id,name,username,role,joined_at,last_active)
          VALUES(?,?,?,'Free',?,?)
          ON CONFLICT(user_id) DO UPDATE SET
            name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE telegram_users.name END,
            username=CASE WHEN excluded.username<>'' THEN excluded.username ELSE telegram_users.username END,
            joined_at=CASE WHEN telegram_users.joined_at IS NULL OR telegram_users.joined_at='' THEN excluded.joined_at ELSE telegram_users.joined_at END,
            last_active=COALESCE(excluded.last_active,telegram_users.last_active)`);
        for (const user of arrayFrom(data)) {
          const id = firstDefined(user.userId, user.user_id, user.id, user.key);
          if (id === undefined || !/^\d{1,24}$/.test(String(id))) continue;
          stmt.run(String(id), String(firstDefined(user.name, user.firstName, '')).slice(0, 180), String(firstDefined(user.username, '')).replace(/^@/, '').slice(0, 80), String(firstDefined(user.joinedAt, user.joined_at, new Date().toISOString())), (firstDefined(user.lastActive, user.last_active) ?? null));
          imported++;
        }
      } else if (source.type === 'stats') {
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          const stmt = db.prepare("INSERT INTO app_stats(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP");
          for (const [key, value] of Object.entries(data)) {
            const parsed = Number(value);
            if (Number.isFinite(parsed) && parsed >= 0) { stmt.run(`legacy_${key}`, Math.floor(parsed)); imported++; }
          }
        }
      } else if (source.type === 'panel_users') {
        const stmt = db.prepare(`INSERT INTO panel_users(telegram_id,username,password_hash,role,is_active)
          VALUES(?,?,?,?,?) ON CONFLICT(username) DO UPDATE SET telegram_id=COALESCE(excluded.telegram_id,panel_users.telegram_id),
          role=excluded.role,is_active=excluded.is_active,updated_at=CURRENT_TIMESTAMP`);
        for (const user of arrayFrom(data)) {
          const username = String(firstDefined(user.username, user.user, user.key, '')).trim().replace(/^@/, '').slice(0, 80);
          if (!/^[a-zA-Z0-9_.-]{3,80}$/.test(username)) continue;
          const passHash = String(firstDefined(user.password_hash, user.passwordHash, '')).slice(0, 500);
          const telegramId = firstDefined(user.telegram_id, user.telegramId, user.userId) ?? null;
          stmt.run(telegramId === null ? null : String(telegramId), username, passHash, roleName(user.role), user.is_active === false || user.status === 'disabled' ? 0 : 1);
          imported++;
        }
      } else if (source.type === 'products') {
        const stmt = db.prepare('INSERT INTO products(name,description,price,active) VALUES(?,?,?,?)');
        for (const product of arrayFrom(data)) {
          const name = String(firstDefined(product.name, product.title, '')).trim().slice(0, 140);
          if (!name) continue;
          const price = Math.max(0, Math.floor(Number(firstDefined(product.price, product.amount, 0)) || 0));
          stmt.run(name, String(firstDefined(product.description, product.desc, '')).slice(0, 3000), price, product.active === false ? 0 : 1);
          imported++;
        }
      } else if (source.type === 'premium_users') {
        const stmt = db.prepare(`INSERT INTO premium_users(user_id,expires_at,source) VALUES(?,?,'legacy')
          ON CONFLICT(user_id) DO UPDATE SET expires_at=excluded.expires_at`);
        for (const item of arrayFrom(data)) {
          const id = firstDefined(item.userId, item.user_id, item.id, item.key);
          if (id === undefined || !/^\d{1,24}$/.test(String(id))) continue;
          let expiry = firstDefined(item.expiresAt, item.expires_at, item.expiry, item.value) ?? null;
          if (expiry !== null && typeof expiry === 'number') expiry = new Date(expiry < 1e12 ? expiry * 1000 : expiry).toISOString();
          if (expiry !== null && typeof expiry !== 'string') expiry = JSON.stringify(expiry);
          stmt.run(String(id), expiry === null ? null : String(expiry));
          imported++;
        }
      }
      db.prepare('INSERT INTO migration_log(source,digest,imported_rows) VALUES(?,?,?) ON CONFLICT(source) DO UPDATE SET digest=excluded.digest,imported_rows=excluded.imported_rows,migrated_at=CURRENT_TIMESTAMP').run(source.type, digest, imported);
    });
    outcomes.push({ source: source.type, status: 'imported', imported, file: path.relative(root, file) });
  }
  return outcomes;
}

if (require.main === module) {
  const argIndex = process.argv.indexOf('--from');
  const from = argIndex >= 0 ? process.argv[argIndex + 1] : config.legacyDataDir;
  try {
    const results = migrateLegacy({ from });
    process.stdout.write(`${JSON.stringify({ migration: 'complete', results }, null, 2)}\n`);
  } catch (error) {
    process.stderr.write(`Migration failed: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}
module.exports = { migrateLegacy, readJson, arrayFrom };
