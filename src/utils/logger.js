'use strict';

const SECRET_FIELD = /(["']?[A-Za-z0-9_-]*(?:access[_-]?(?:tokens?|keys?)|refresh[_-]?tokens?|tokens?|secret|password|api[_-]?keys?|authorization|cookie|private[_-]?key|client[_-]?secret|credentials?)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/ig;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/ig;
const GITHUB_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;
const TELEGRAM_TOKEN = /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/g;
const OPENAI_TOKEN = /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g;
const GOOGLE_KEY = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const AWS_ACCESS_KEY = /\bAKIA[0-9A-Z]{16}\b/g;
const JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const PRIVATE_KEY_BLOCK = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g;

function redact(value) {
  return String(value ?? '')
    .replace(PRIVATE_KEY_BLOCK, '[REDACTED PRIVATE KEY]')
    .replace(BEARER, '$1 [REDACTED]')
    .replace(GITHUB_TOKEN, '[REDACTED GITHUB TOKEN]')
    .replace(TELEGRAM_TOKEN, '[REDACTED TELEGRAM TOKEN]')
    .replace(OPENAI_TOKEN, '[REDACTED API TOKEN]')
    .replace(GOOGLE_KEY, '[REDACTED API KEY]')
    .replace(AWS_ACCESS_KEY, '[REDACTED AWS KEY]')
    .replace(JWT, '[REDACTED JWT]')
    .replace(SECRET_FIELD, '$1[REDACTED]');
}
function serialize(item) {
  if (item instanceof Error) return `${item.name}: ${redact(item.message)}`;
  if (typeof item === 'string') return redact(item);
  try { return redact(JSON.stringify(item)); } catch { return '[Unserializable log value]'; }
}
function write(level, args) {
  const line = `${new Date().toISOString()} [${level.toUpperCase()}] ${args.map(serialize).join(' ')}`;
  (level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}
module.exports = Object.freeze({
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
  debug: (...args) => { if (process.env.LOG_LEVEL === 'debug') write('debug', args); },
  redact
});
