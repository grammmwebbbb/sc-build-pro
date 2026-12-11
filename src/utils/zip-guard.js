'use strict';

const path = require('node:path');

function validateZipEntries(entries, {
  maxEntries = 10000,
  maxExpandedBytes = 500 * 1024 * 1024,
  maxEntryBytes = 150 * 1024 * 1024,
  maxCompressionRatio = 250
} = {}) {
  if (!Array.isArray(entries) || entries.length > maxEntries) throw new Error(`ZIP contains too many entries (maximum ${maxEntries})`);
  const names = new Map();
  let expandedBytes = 0;
  for (const entry of entries) {
    const original = String(entry?.entryName ?? '');
    if (!original || original.includes('\0')) throw new Error('ZIP contains an empty or invalid path');
    const slashName = original.replace(/\\/g, '/');
    const isDirectory = Boolean(entry.isDirectory || slashName.endsWith('/'));
    const raw = isDirectory ? slashName.replace(/\/+$/, '') : slashName;
    const normalized = path.posix.normalize(raw);
    if (!normalized || normalized !== raw || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../') || path.posix.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
      throw new Error('ZIP contains an unsafe path entry');
    }
    const mode = (Number(entry?.header?.attr || 0) >>> 16) & 0xF000;
    if (mode === 0xA000) throw new Error('ZIP symbolic links are not accepted');
    if ((Number(entry?.header?.flags || 0) & 0x1) !== 0) throw new Error('Encrypted ZIP entries are not accepted');
    const key = normalized.toLocaleLowerCase('en-US');
    if (names.has(key)) throw new Error('ZIP contains duplicate or case-colliding paths');
    names.set(key, { isDirectory, original });
    const size = Number(entry?.header?.size || 0);
    const compressed = Number(entry?.header?.compressedSize || 0);
    if (!Number.isSafeInteger(size) || size < 0 || size > maxEntryBytes) throw new Error(`A ZIP entry exceeds the ${Math.floor(maxEntryBytes / 1024 / 1024)} MB entry limit`);
    expandedBytes += size;
    if (expandedBytes > maxExpandedBytes) throw new Error(`Expanded ZIP exceeds the ${Math.floor(maxExpandedBytes / 1024 / 1024)} MB limit`);
    if (size > 1024 * 1024 && (compressed <= 0 || size / compressed > maxCompressionRatio)) throw new Error('ZIP contains an excessive compression ratio');
  }
  // Reject a regular file used as a parent directory, regardless of archive entry order.
  for (const [key, value] of names) {
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parent = names.get(parts.slice(0, i).join('/'));
      if (parent && !parent.isDirectory) throw new Error('ZIP contains a file/directory path collision');
    }
    if (!value.isDirectory && [...names.keys()].some(other => other.startsWith(`${key}/`))) throw new Error('ZIP contains a file/directory path collision');
  }
  return { entries: entries.length, expandedBytes };
}

module.exports = { validateZipEntries };
