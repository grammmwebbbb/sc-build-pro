'use strict';

const crypto = require('node:crypto');

function callbackKey(query) {
  const value = [query?.from?.id ?? '', query?.message?.chat?.id ?? '', query?.message?.message_id ?? '', String(query?.data ?? '')].join(':');
  return crypto.createHash('sha256').update(value).digest('hex');
}

function claimTelegramCallback(db, query, { now = Date.now(), ttlMs = 10 * 60 * 1000, maxEntries = 5000 } = {}) {
  const key = callbackKey(query);
  db.prepare('DELETE FROM telegram_callback_receipts WHERE expires_at<=?').run(now);
  const result = db.prepare('INSERT OR IGNORE INTO telegram_callback_receipts(callback_key,expires_at) VALUES(?,?)').run(key, now + ttlMs);
  if (!result.changes) return false;
  db.prepare(`DELETE FROM telegram_callback_receipts WHERE callback_key IN (
    SELECT callback_key FROM telegram_callback_receipts ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?
  )`).run(maxEntries);
  return true;
}

module.exports = { claimTelegramCallback, callbackKey };
