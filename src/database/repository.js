'use strict';

const crypto = require('node:crypto');
const { openDatabase } = require('./connection');
const { initializeDatabase } = require('./index');

class Repository {
  constructor(db = openDatabase()) { this.db = initializeDatabase(db); }
  getUser(userId) { return this.db.prepare('SELECT * FROM telegram_users WHERE user_id=?').get(String(userId)) || null; }
  touchUser(userId, profile = {}) {
    const id = String(userId);
    this.db.prepare(`INSERT INTO telegram_users(user_id,name,username,last_active) VALUES(?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(user_id) DO UPDATE SET name=CASE WHEN excluded.name<>'' THEN excluded.name ELSE telegram_users.name END,
      username=CASE WHEN excluded.username<>'' THEN excluded.username ELSE telegram_users.username END,last_active=CURRENT_TIMESTAMP`)
      .run(id, String(profile.name || '').slice(0,180), String(profile.username || '').replace(/^@/,'').slice(0,80));
    return this.getUser(id);
  }
  listUsers({ limit = 100, offset = 0, role } = {}) {
    if (role) return this.db.prepare('SELECT user_id,name,username,role,credits,joined_at,last_active,is_blocked FROM telegram_users WHERE role=? ORDER BY joined_at DESC LIMIT ? OFFSET ?').all(role, limit, offset);
    return this.db.prepare('SELECT user_id,name,username,role,credits,joined_at,last_active,is_blocked FROM telegram_users ORDER BY joined_at DESC LIMIT ? OFFSET ?').all(limit, offset);
  }
  setRole(userId, role) { return this.db.prepare('UPDATE telegram_users SET role=? WHERE user_id=?').run(role, String(userId)).changes > 0; }
  addCredits(userId, amount) {
    if (!Number.isSafeInteger(amount) || amount < -1000000 || amount > 1000000) throw new Error('Invalid credit amount');
    return this.db.prepare('UPDATE telegram_users SET credits=MAX(0,credits+?) WHERE user_id=?').run(amount, String(userId)).changes > 0;
  }
  chargeCredits(userId, amount) {
    const result = this.db.prepare('UPDATE telegram_users SET credits=credits-? WHERE user_id=? AND (role IN (\'Owner\',\'Admin\') OR credits>=?)').run(amount, String(userId), amount);
    return result.changes > 0;
  }
  createRedeemCode({ code, credits, maxUses, createdBy, expiresAt = null }) {
    this.db.prepare('INSERT INTO redeem_codes(code,credits,max_uses,created_by,expires_at) VALUES(?,?,?,?,?)').run(code.toUpperCase(), credits, maxUses, String(createdBy), expiresAt);
    return this.db.prepare('SELECT * FROM redeem_codes WHERE code=?').get(code.toUpperCase());
  }
  redeem(userId, rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const item = this.db.prepare('SELECT * FROM redeem_codes WHERE code=?').get(code);
      if (!item) throw new Error('Kode redeem tidak ditemukan');
      if (item.expires_at && Date.parse(item.expires_at) <= Date.now()) throw new Error('Kode redeem sudah kedaluwarsa');
      if (item.used_count >= item.max_uses) throw new Error('Kuota kode redeem sudah habis');
      const user = this.getUser(userId);
      if (!user) throw new Error('Kirim /start terlebih dahulu');
      this.db.prepare('INSERT INTO redeem_uses(code,user_id) VALUES(?,?)').run(code, String(userId));
      this.db.prepare('UPDATE redeem_codes SET used_count=used_count+1 WHERE code=?').run(code);
      this.db.prepare('UPDATE telegram_users SET credits=credits+? WHERE user_id=?').run(item.credits, String(userId));
      this.db.exec('COMMIT');
      return item.credits;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  createJob({ id = crypto.randomUUID(), userId, chatId = null, kind, payload, maxAttempts = 2 }) {
    this.db.prepare(`INSERT INTO build_jobs(id,user_id,chat_id,kind,payload_json,status,max_attempts)
      VALUES(?,?,?,?,?,'queued',?)`).run(id, String(userId), chatId === null ? null : String(chatId), kind, JSON.stringify(payload || {}), maxAttempts);
    return this.db.prepare('SELECT * FROM build_jobs WHERE id=?').get(id);
  }
  getJob(id) { return this.db.prepare('SELECT * FROM build_jobs WHERE id=?').get(id) || null; }
  listJobs({ limit = 50, userId } = {}) {
    if (userId) return this.db.prepare('SELECT * FROM build_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(String(userId), limit);
    return this.db.prepare('SELECT * FROM build_jobs ORDER BY created_at DESC LIMIT ?').all(limit);
  }
}
module.exports = { Repository };
