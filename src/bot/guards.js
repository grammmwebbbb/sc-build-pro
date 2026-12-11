'use strict';

class BoundedRateLimiter {
  constructor({ windowMs = 60000, max = 25, maxUsers = 10000, now = Date.now } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.maxUsers = maxUsers;
    this.now = now;
    this.windows = new Map();
  }

  allow(userId) {
    const now = this.now();
    const key = String(userId);
    const previous = this.windows.get(key) || [];
    const active = previous.filter(timestamp => now - timestamp < this.windowMs);
    if (active.length >= this.max) {
      this.windows.set(key, active);
      this.prune(now);
      return false;
    }
    active.push(now);
    this.windows.delete(key);
    this.windows.set(key, active);
    this.prune(now);
    return true;
  }

  prune(now = this.now()) {
    for (const [key, timestamps] of this.windows) {
      const active = timestamps.filter(timestamp => now - timestamp < this.windowMs);
      if (active.length) this.windows.set(key, active);
      else this.windows.delete(key);
    }
    while (this.windows.size > this.maxUsers) this.windows.delete(this.windows.keys().next().value);
  }
}

class CallbackGuard {
  constructor({ ttlMs = 10 * 60 * 1000, maxEntries = 5000, now = Date.now } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.now = now;
    this.seen = new Map();
  }

  claim(query) {
    const messageId = query?.message?.message_id ?? 'no-message';
    const chatId = query?.message?.chat?.id ?? 'no-chat';
    const userId = query?.from?.id ?? 'no-user';
    const data = String(query?.data ?? '');
    const key = `${userId}:${chatId}:${messageId}:${data}`;
    const now = this.now();
    this.prune(now);
    const expires = this.seen.get(key);
    if (expires && expires > now) return false;
    this.seen.delete(key);
    this.seen.set(key, now + this.ttlMs);
    while (this.seen.size > this.maxEntries) this.seen.delete(this.seen.keys().next().value);
    return true;
  }

  prune(now = this.now()) {
    for (const [key, expires] of this.seen) if (expires <= now) this.seen.delete(key);
  }
}

module.exports = { BoundedRateLimiter, CallbackGuard };
