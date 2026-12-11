'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { config } = require('../config/env');
const { detectImageFile } = require('../utils/file-type');

const uploadsRoot = path.resolve(config.uploadsDir);
const SAFE_INLINE_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp',
  'image/bmp', 'image/avif'
]);
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_LINKS = 10000;
const links = new Map();

function isWithin(root, target) {
  const relative = path.relative(root, target);
  return Boolean(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function createTemporaryFileLink(filePath, options = {}) {
  const absolute = path.resolve(filePath);
  const [rootReal, fileReal] = await Promise.all([
    fs.realpath(uploadsRoot),
    fs.realpath(absolute)
  ]);
  if (!isWithin(rootReal, fileReal)) throw new Error('Temporary share path must be inside the upload workspace');
  const info = await fs.stat(fileReal);
  if (!info.isFile() || info.size < 1 || info.size > MAX_FILE_BYTES) throw new Error('Temporary share file is missing or too large');

  const detected = await detectImageFile(fileReal);
  const contentType = String(options.contentType || '').toLowerCase().split(';')[0].trim();
  if (!SAFE_INLINE_TYPES.has(contentType) || contentType !== detected.mimeType) throw new Error('Temporary share MIME must match the detected raster image content');
  const requestedTtl = Number(options.ttlMs ?? 60 * 60 * 1000);
  if (!Number.isFinite(requestedTtl)) throw new Error('Temporary link lifetime must be a finite number');
  const ttlMs = Math.max(60_000, Math.min(requestedTtl, 24 * 60 * 60 * 1000));

  const now = Date.now();
  for (const [oldToken, entry] of links) {
    if (entry.expiresAt <= now) {
      links.delete(oldToken);
      await fs.rm(entry.path, { force: true }).catch(() => {});
    }
  }
  if (links.size >= MAX_LINKS) throw new Error('Temporary share capacity is full; retry after expired links are cleaned up');

  const token = crypto.randomBytes(32).toString('base64url');
  links.set(token, {
    path: fileReal,
    contentType,
    fileName: String(options.fileName || path.basename(fileReal)).replace(/[\r\n"\\]/g, '_').slice(0, 120),
    expiresAt: now + ttlMs
  });
  return token;
}

async function resolveTemporaryFileLink(token) {
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(String(token || ''))) return null;
  const entry = links.get(token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    links.delete(token);
    await fs.rm(entry.path, { force: true }).catch(() => {});
    return null;
  }
  try {
    const [rootReal, fileReal] = await Promise.all([fs.realpath(uploadsRoot), fs.realpath(entry.path)]);
    if (!isWithin(rootReal, fileReal)) throw new Error('Temporary path escaped upload workspace');
    const info = await fs.stat(fileReal);
    if (!info.isFile() || info.size < 1 || info.size > MAX_FILE_BYTES) throw new Error('Temporary image is missing or invalid');
    return { ...entry, path: fileReal };
  } catch {
    links.delete(token);
    return null;
  }
}

async function cleanupTemporaryFileLinks() {
  const now = Date.now();
  let removed = 0;
  for (const [token, entry] of links) {
    if (entry.expiresAt <= now) {
      links.delete(token);
      await fs.rm(entry.path, { force: true }).catch(() => {});
      removed++;
    }
  }
  return removed;
}

module.exports = { createTemporaryFileLink, resolveTemporaryFileLink, cleanupTemporaryFileLinks };
