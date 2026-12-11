'use strict';

const path = require('node:path');

function detectImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) throw new TypeError('Image content must be a Buffer');
  if (buffer.length < 12) throw new Error('Uploaded file is too small to be a supported image');
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return { mimeType: 'image/png', extension: 'png' };
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { mimeType: 'image/jpeg', extension: 'jpg' };
  if (buffer.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) return { mimeType: 'image/gif', extension: 'gif' };
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return { mimeType: 'image/webp', extension: 'webp' };
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return { mimeType: 'image/bmp', extension: 'bmp' };
  if (buffer.subarray(4, 12).toString('ascii') === 'ftypavif' || buffer.subarray(4, 12).toString('ascii') === 'ftypavis') return { mimeType: 'image/avif', extension: 'avif' };
  throw new Error('Unsupported image format. Allowed formats: PNG, JPEG, GIF, WebP, BMP and AVIF.');
}

async function detectImageFile(filePath) {
  const fs = require('node:fs/promises');
  const info = await fs.stat(filePath);
  if (!info.isFile() || info.size > 100 * 1024 * 1024) throw new Error('Image file is missing or exceeds 100 MB');
  const handle = await fs.open(filePath, 'r');
  try {
    const bytes = Buffer.alloc(Math.min(32, info.size));
    await handle.read(bytes, 0, bytes.length, 0);
    return detectImageBuffer(bytes);
  } finally { await handle.close(); }
}

function safeDownloadName(name, fallback = 'image') {
  const base = path.basename(String(name || fallback)).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 100);
  return base || fallback;
}

module.exports = { detectImageBuffer, detectImageFile, safeDownloadName };
