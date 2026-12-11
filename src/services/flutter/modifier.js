'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { config } = require('../../config/env');
const { validateZipEntries } = require('../../utils/zip-guard');

const COLOR_PRESETS = Object.freeze({ merah:'F44336', biru:'2196F3', hijau:'4CAF50', ungu:'9C27B0', kuning:'FFC107', orange:'FF9800', pink:'E91E63', hitam:'212121', putih:'FAFAFA', cyan:'00BCD4', indigo:'3F51B5', teal:'009688' });
const TEXT_EXTENSIONS = new Set(['.dart','.yaml','.yml','.xml','.gradle','.kts','.properties','.json','.html','.css','.js','.txt','.md','.toml']);
function isValidHex(value) { return /^[0-9a-f]{6}$/i.test(String(value || '')); }
function validatePackageName(value) {
  const text = String(value || '').trim();
  if (text.length > 180 || !/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,8}$/.test(text)) throw new Error('Package name must use lowercase Java segments, e.g. com.example.myapp');
  return text;
}
function validateAppName(value) {
  const text = String(value || '').normalize('NFKC').trim();
  if (!text || text.length > 40 || /[\x00-\x1f<>"'`\\/]/.test(text)) throw new Error('App name must be 1–40 printable characters and cannot contain path or markup symbols');
  return text;
}
function validateEndpoint(value) {
  const url = new URL(String(value || ''));
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.href.length > 2048) throw new Error('URL must be a valid HTTP(S) endpoint without credentials');
  if (url.protocol === 'http:' && !['localhost','127.0.0.1'].includes(url.hostname)) throw new Error('Public endpoints must use HTTPS');
  return url.toString();
}
function validateIconBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16 || buffer.length > 5 * 1024 * 1024) throw new Error('Icon must be a valid image smaller than 5 MB');
  const png = buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const jpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const webp = buffer.subarray(0,4).toString() === 'RIFF' && buffer.subarray(8,12).toString() === 'WEBP';
  if (!png && !jpg && !webp) throw new Error('Icon file must be PNG, JPG or WebP');
}
function openZip(zipPath) { if (!path.isAbsolute(zipPath)) throw new Error('ZIP path must be absolute'); const AdmZip = require('adm-zip'); const zip = new AdmZip(zipPath); validateZipEntries(zip.getEntries()); return zip; }
function textEntries(zip) { return zip.getEntries().filter(entry => !entry.isDirectory && TEXT_EXTENSIONS.has(path.extname(entry.entryName).toLowerCase()) && entry.header.size <= 5 * 1024 * 1024); }
function saveZip(zip, outputPath) { const out = path.resolve(outputPath); zip.writeZip(out); return out; }
function scanUrlsInZip(zipPath) {
  const zip = openZip(zipPath); const found = new Set();
  for (const entry of textEntries(zip)) {
    const text = entry.getData().toString('utf8');
    for (const match of text.matchAll(/https?:\/\/[^\s"'<>`]+/g)) found.add(match[0].replace(/[),.;]+$/,''));
  }
  return [...found].slice(0,1000);
}
function replaceDomainInZip(zipPath, oldValue, newValue, outputPath) {
  const oldUrl = validateEndpoint(oldValue); const newUrl = validateEndpoint(newValue);
  const zip = openZip(zipPath); const changedFiles = []; let totalOccurrences = 0;
  for (const entry of textEntries(zip)) {
    let text = entry.getData().toString('utf8');
    const count = text.split(oldUrl).length - 1;
    if (count) { text = text.split(oldUrl).join(newUrl); zip.updateFile(entry.entryName, Buffer.from(text)); changedFiles.push({ file: entry.entryName, count }); totalOccurrences += count; }
  }
  saveZip(zip, outputPath); return { changedFiles, totalOccurrences };
}
function scanDominantColors(zipPath) {
  const zip = openZip(zipPath); const counts = new Map();
  for (const entry of textEntries(zip)) {
    const text = entry.getData().toString('utf8');
    for (const match of text.matchAll(/#([0-9a-f]{6})\b/gi)) counts.set(match[1].toUpperCase(), (counts.get(match[1].toUpperCase()) || 0) + 1);
  }
  return [...counts].sort((a,b)=>b[1]-a[1]).slice(0,50).map(([hex,count])=>({hex,count}));
}
function replaceColorInZip(zipPath, oldHex, newHex, outputPath) {
  if (!isValidHex(oldHex) || !isValidHex(newHex)) throw new Error('Colors must be six-digit hexadecimal values');
  const zip = openZip(zipPath); const source = `#${oldHex.toUpperCase()}`; const replacement = `#${newHex.toUpperCase()}`;
  const changedFiles = []; let totalOccurrences = 0;
  for (const entry of textEntries(zip)) {
    const text = entry.getData().toString('utf8'); const count = text.split(source).length - 1;
    if (count) { zip.updateFile(entry.entryName, Buffer.from(text.split(source).join(replacement))); changedFiles.push({file:entry.entryName,count}); totalOccurrences += count; }
  }
  saveZip(zip, outputPath); return { changedFiles, totalOccurrences };
}
function scanIconTargets(zipPath) {
  const zip = openZip(zipPath);
  return zip.getEntries().filter(e => !e.isDirectory && /(^|\/)(mipmap[^/]*|drawable[^/]*|assets\/icons?)\//i.test(e.entryName) && /(launcher|app[_-]?icon|ic_logo)/i.test(path.basename(e.entryName)) && /\.(png|jpe?g|webp)$/i.test(e.entryName)).map(e => e.entryName);
}
async function replaceIconInZip(zipPath, iconPath, outputPath) {
  const buffer = await fs.readFile(iconPath); validateIconBuffer(buffer);
  const zip = openZip(zipPath); const targets = scanIconTargets(zipPath);
  if (!targets.length) throw new Error('No recognised launcher icon targets found in this ZIP');
  const sharp = require('sharp');
  for (const target of targets) {
    const base = path.basename(target).toLowerCase();
    const size = /xxxhdpi/.test(target) ? 192 : /xxhdpi/.test(target) ? 144 : /xhdpi/.test(target) ? 96 : /hdpi/.test(target) ? 72 : /mdpi/.test(target) ? 48 : /20x20/.test(base) ? 20 : 192;
    const ext = path.extname(target).toLowerCase();
    let image = sharp(buffer).resize(size,size,{fit:'cover'});
    const converted = ext === '.webp' ? await image.webp().toBuffer() : ext === '.jpg' || ext === '.jpeg' ? await image.jpeg().toBuffer() : await image.png().toBuffer();
    zip.updateFile(target, converted);
  }
  saveZip(zip, outputPath); return { changedFiles: targets, totalOccurrences: targets.length };
}
function replaceAppNameInZip(zipPath, appName, outputPath) {
  const safeName = validateAppName(appName); const zip = openZip(zipPath); const changedFiles=[];
  for (const entry of textEntries(zip)) {
    if (!['AndroidManifest.xml','pubspec.yaml','strings.xml'].includes(path.basename(entry.entryName))) continue;
    let text = entry.getData().toString('utf8'); let changed=false;
    if (entry.entryName.endsWith('AndroidManifest.xml')) {
      const next=text.replace(/android:label="[^"]*"/g,`android:label="${safeName.replace(/&/g,'&amp;').replace(/"/g,'&quot;')}"`);
      changed ||= next!==text; text=next;
    } else if (path.basename(entry.entryName)==='strings.xml') {
      const next=text.replace(/(<string\s+name="app_name">)[\s\S]*?(<\/string>)/,`$1${safeName.replace(/&/g,'&amp;').replace(/</g,'&lt;')}$2`);
      changed ||= next!==text; text=next;
    } else if (path.basename(entry.entryName)==='pubspec.yaml') {
      const next=text.replace(/^name:\s*[^\r\n]+/m,`name: ${safeName.toLowerCase().replace(/[^a-z0-9_]+/g,'_').replace(/^\d/,'app_')}`);
      changed ||= next!==text; text=next;
    }
    if (changed) { zip.updateFile(entry.entryName,Buffer.from(text)); changedFiles.push(entry.entryName); }
  }
  saveZip(zip,outputPath); return { changedFiles, totalOccurrences: changedFiles.length };
}
function validateSigningConfig(signing = {}) {
  const keys=['storeFile','storePassword','keyAlias','keyPassword']; const present=keys.filter(k=>Boolean(signing[k]));
  if (present.length && present.length !== keys.length) throw new Error('Signing requires storeFile, storePassword, keyAlias and keyPassword together');
  if (signing.storeFile && (!path.isAbsolute(signing.storeFile) || !/\.(jks|keystore)$/i.test(signing.storeFile))) throw new Error('Signing keystore path must be absolute and end in .jks or .keystore');
  return present.length === keys.length;
}
function scanConfiguration(zipPath) {
  const zip = openZip(zipPath); const entries = zip.getEntries().map(e=>e.entryName);
  const gradle = entries.filter(name=>/(build\.gradle(\.kts)?|pubspec\.yaml)$/.test(name));
  const icons = scanIconTargets(zipPath);
  return { gradleFiles:gradle, iconTargets:icons, urls:scanUrlsInZip(zipPath), colors:scanDominantColors(zipPath) };
}
module.exports = { replaceDomainInZip, scanUrlsInZip, scanDominantColors, replaceColorInZip, replaceIconInZip, scanIconTargets, replaceAppNameInZip, COLOR_PRESETS, isValidHex, validatePackageName, validateAppName, validateEndpoint, validateIconBuffer, validateSigningConfig, scanConfiguration };
