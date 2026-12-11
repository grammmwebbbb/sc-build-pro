'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const excluded = new Set(['node_modules', '.git', 'backups', 'tmp', 'data']);
const jsFiles = [];
const htmlFiles = [];
const jsonFiles = [];
const shellFiles = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!excluded.has(entry.name)) walk(path.join(directory, entry.name));
      continue;
    }
    if (!entry.isFile()) continue;
    const file = path.join(directory, entry.name);
    const ext = path.extname(entry.name).toLowerCase();
    if (ext === '.js' || ext === '.cjs' || ext === '.mjs') jsFiles.push(file);
    if (ext === '.html' || ext === '.htm') htmlFiles.push(file);
    if (ext === '.json') jsonFiles.push(file);
    if (ext === '.sh') shellFiles.push(file);
  }
}

walk(root);
let failed = 0;
let inlineScripts = 0;
let shellChecks = 0;
let jsonChecks = 0;
function issue(label, file, detail = '') {
  failed++;
  process.stderr.write(`${label} ${path.relative(root, file)}${detail ? `: ${detail}` : ''}\n`);
}

for (const file of jsFiles) {
  const check = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (check.status !== 0) issue('SYNTAX ERROR', file, (check.stderr || check.stdout || '').trim().slice(0, 500));
}

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = match[1] || '';
    if (/\bsrc\s*=/.test(attrs) || /type\s*=\s*["'](?:application\/(?:ld\+json|json)|importmap)["']/i.test(attrs)) continue;
    inlineScripts++;
    try { new vm.Script(match[2], { filename: `${path.relative(root, file)}#inline-script-${inlineScripts}` }); }
    catch (error) { issue('INLINE JS SYNTAX ERROR', file, error.message); }
  }
}

for (const file of shellFiles) {
  const check = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
  shellChecks++;
  if (check.status !== 0) issue('SHELL SYNTAX ERROR', file, (check.stderr || check.stdout || '').trim().slice(0, 500));
}

for (const file of jsonFiles) {
  jsonChecks++;
  try { JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { issue('JSON SYNTAX ERROR', file, error.message); }
}

const forbidden = [/\bTODO\b/i, /\bFIXME\b/i, /\/\/\s*\.\.\./, /function\s+[\w$]+\s*\([^)]*\)\s*\{\s*\}/];
for (const file of jsFiles) {
  const source = fs.readFileSync(file, 'utf8');
  for (const pattern of forbidden) if (pattern.test(source)) issue('PLACEHOLDER OR EMPTY IMPLEMENTATION', file, String(pattern));
}

process.stdout.write(`JavaScript syntax files: ${jsFiles.length}\nInline script blocks: ${inlineScripts}\nShell scripts checked: ${shellChecks}\nJSON files checked: ${jsonChecks}\nAudit result: ${failed === 0 ? 'PASS' : `FAIL (${failed} issues)`}\n`);
if (failed) process.exitCode = 1;
