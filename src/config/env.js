'use strict';

const path = require('node:path');
try { require('dotenv').config({ path: path.resolve(process.cwd(), '.env') }); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  const envFile = path.resolve(process.cwd(), '.env');
  if (require('node:fs').existsSync(envFile)) {
    for (const line of require('node:fs').readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
      const value = match[2].replace(/^(['"])(.*)\1$/, '$2'); process.env[match[1]] = value;
    }
  }
}

function number(name, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid numeric environment variable: ${name}`);
  return Math.floor(value);
}
function list(name) { return String(process.env[name] || '').split(/[;,]/).map(s => s.trim()).filter(Boolean); }
function bool(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const normalized = raw.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`Invalid boolean environment variable: ${name}`);
}

const config = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development', isProduction: (process.env.NODE_ENV || 'development') === 'production',
  host: process.env.HOST || '127.0.0.1', port: number('PORT', 3000, 1, 65535), appBaseUrl: process.env.APP_BASE_URL || '',
  botToken: process.env.BOT_TOKEN || '', ownerId: process.env.OWNER_ID || '', ownerChatId: process.env.OWNER_CHAT_ID || process.env.OWNER_ID || '',
  adminIds: list('ADMIN_IDS'), telegramPolling: bool('TELEGRAM_POLLING', true), telegramWebhookUrl: process.env.TELEGRAM_WEBHOOK_URL || '', telegramWebhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || '',
  sessionSecret: process.env.SESSION_SECRET || '', jwtSecret: process.env.JWT_SECRET || '', licenseSigningSecret: process.env.LICENSE_SIGNING_SECRET || '', cookieSecure: bool('COOKIE_SECURE', (process.env.NODE_ENV || 'development') === 'production'),
  databasePath: path.resolve(process.env.DATABASE_PATH || './data/sc-build.sqlite'), legacyDataDir: path.resolve(process.env.LEGACY_DATA_DIR || './legacy-data'), autoMigrate: bool('AUTO_MIGRATE', true),
  backupDir: path.resolve(process.env.BACKUP_DIR || './backups'), backupTime: process.env.BACKUP_TIME || '03:15', backupRetentionDays: number('BACKUP_RETENTION_DAYS', 14, 1, 365),
  queueConcurrency: number('QUEUE_CONCURRENCY', 1, 1, 8), queueMaxPending: number('QUEUE_MAX_PENDING', 100, 1, 10000), queueMaxPerUser: number('QUEUE_MAX_PER_USER', 5, 1, 100), queueMaxAttempts: number('QUEUE_MAX_ATTEMPTS', 2, 1, 10), buildTimeoutMs: number('BUILD_TIMEOUT_MS', 1800000, 1000, 7200000),
  gradleHeapMb: number('GRADLE_HEAP_MB', 1024, 512, 4096), gradleWorkers: number('GRADLE_MAX_WORKERS', 1, 1, 8),
  artifactRetentionDays: number('ARTIFACT_RETENTION_DAYS', 14, 1, 365),
  buildWorkspace: path.resolve(process.env.BUILD_WORKSPACE || './tmp/builds'), artifactDir: path.resolve(process.env.ARTIFACT_DIR || './tmp/artifacts'), uploadsDir: path.resolve(process.env.UPLOADS_DIR || './tmp/uploads'), buildRetryBaseMs: number('BUILD_RETRY_BASE_MS', 1500, 100, 60000), autoCleanupWorkspace: bool('AUTO_CLEANUP_WORKSPACE', true),
  githubToken: process.env.GITHUB_TOKEN || '', githubOwner: process.env.GITHUB_OWNER || '', githubRepo: process.env.GITHUB_REPO || '', githubWorkflowFile: process.env.GITHUB_WORKFLOW_FILE || 'build.yml', githubBranch: process.env.GITHUB_BRANCH || 'main', githubApiUrl: process.env.GITHUB_API_URL || 'https://api.github.com',
  githubGenetikToken: process.env.GITHUB_GENETIK_TOKEN || '', githubGenetikOwner: process.env.GITHUB_GENETIK_OWNER || '', githubGenetikRepo: process.env.GITHUB_GENETIK_REPO || '', githubGenetikWorkflowFile: process.env.GITHUB_GENETIK_WORKFLOW_FILE || 'build.yml', githubGenetikBranch: process.env.GITHUB_GENETIK_BRANCH || 'main', githubWeb2apkWorkflowFile: process.env.GITHUB_WEB2APK_WORKFLOW_FILE || 'web2apk.yml', githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET || '', githubPollIntervalMs: number('GITHUB_POLL_INTERVAL_MS', 5000, 500, 60000), githubBuildMaxWaitMs: number('GITHUB_BUILD_MAX_WAIT_MS', 1800000, 1000, 7200000), githubArtifactMaxBytes: number('GITHUB_ARTIFACT_MAX_BYTES', 512 * 1024 * 1024, 1024 * 1024, 2 * 1024 * 1024 * 1024),
  flutterBin: process.env.FLUTTER_BIN || (process.env.FLUTTER_HOME ? path.join(process.env.FLUTTER_HOME, 'bin', 'flutter') : 'flutter'), androidTrustedSigningRepos: list('ANDROID_TRUSTED_SIGNING_REPOS').map(value => value.toLowerCase().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '')), androidSdkRoot: process.env.ANDROID_SDK_ROOT || '', javaHome: process.env.JAVA_HOME || '', androidKeystorePath: process.env.ANDROID_KEYSTORE_PATH || '', androidKeystorePassword: process.env.ANDROID_KEYSTORE_PASSWORD || '', androidKeyAlias: process.env.ANDROID_KEY_ALIAS || '', androidKeyPassword: process.env.ANDROID_KEY_PASSWORD || '',
  geminiKeys: list('GEMINI_API_KEYS'), geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash', geminiApiBase: process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com',
  deepseekKeys: list('DEEPSEEK_API_KEYS'), deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat', deepseekApiBase: process.env.DEEPSEEK_API_BASE || 'https://api.deepseek.com/v1',
  groqKeys: list('GROQ_API_KEYS'), groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile', groqApiBase: process.env.GROQ_API_BASE || 'https://api.groq.com/openai/v1',
  cerebrasKeys: list('CEREBRAS_API_KEYS'), cerebrasModel: process.env.CEREBRAS_MODEL || 'llama3.1-8b', cerebrasApiBase: process.env.CEREBRAS_API_BASE || 'https://api.cerebras.ai/v1',
  aiRequestTimeoutMs: number('AI_REQUEST_TIMEOUT_MS', 90000, 1000, 300000), aiMaxLogChars: number('AI_MAX_LOG_CHARS', 24000, 2000, 100000), aiAutofixEnabled: bool('AI_AUTOFIX_ENABLED', false), aiAutofixAutoCommit: bool('AI_AUTOFIX_AUTO_COMMIT', false), aiAutofixAutoPush: bool('AI_AUTOFIX_AUTO_PUSH', false),
  qrPaymentUrl: process.env.QR_PAYMENT_URL || '', paymentDanaNumber: process.env.PAYMENT_DANA_NUMBER || '', featureNotifyChat: process.env.FEATURE_NOTIFY_CHAT || '',
  webRateLimitWindowMs: number('WEB_RATE_LIMIT_WINDOW_MS', 900000, 1000, 3600000), webRateLimitMax: number('WEB_RATE_LIMIT_MAX', 180, 1, 10000), botUserRateLimitWindowMs: number('BOT_USER_RATE_LIMIT_WINDOW_MS', 60000, 1000, 3600000), botUserRateLimitMax: number('BOT_USER_RATE_LIMIT_MAX', 25, 1, 1000),
  bootstrapAdminUsername: process.env.BOOTSTRAP_ADMIN_USERNAME || '', bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || ''
});
function validateConfig() {
  const weak = value => !value || value === 'CHANGE_ME' || value.startsWith('CHANGE_ME_') || value.length < 32;
  if (config.isProduction) {
    const secrets = [['SESSION_SECRET', config.sessionSecret], ['JWT_SECRET', config.jwtSecret], ['LICENSE_SIGNING_SECRET', config.licenseSigningSecret]];
    for (const [name, value] of secrets) if (weak(value)) throw new Error(`${name} must be a unique random value of at least 32 characters in production`);
    if (new Set(secrets.map(([, value]) => value)).size !== secrets.length) throw new Error('SESSION_SECRET, JWT_SECRET and LICENSE_SIGNING_SECRET must be different values');
    if (!config.cookieSecure) throw new Error('COOKIE_SECURE must be true in production');
  }
  if (config.telegramWebhookUrl && !config.telegramWebhookSecret) throw new Error('TELEGRAM_WEBHOOK_SECRET is required when webhook mode is configured');
  if (!['development','test','production'].includes(config.nodeEnv)) throw new Error('NODE_ENV must be development, test or production');
  for (const [name, value] of [['GITHUB_API_URL', config.githubApiUrl], ['GEMINI_API_BASE', config.geminiApiBase], ['DEEPSEEK_API_BASE', config.deepseekApiBase], ['GROQ_API_BASE', config.groqApiBase], ['CEREBRAS_API_BASE', config.cerebrasApiBase]]) {
    let parsed; try { parsed = new URL(value); } catch { throw new Error(`${name} must be a valid URL`); }
    if (parsed.protocol !== 'https:' && !(config.nodeEnv !== 'production' && parsed.protocol === 'http:' && ['localhost','127.0.0.1'].includes(parsed.hostname))) throw new Error(`${name} must use HTTPS`);
    if (parsed.username || parsed.password) throw new Error(`${name} must not contain URL credentials`);
  }
  if (config.appBaseUrl) {
    const base = new URL(config.appBaseUrl);
    if ((!['https:'].includes(base.protocol) && !(base.protocol === 'http:' && ['localhost','127.0.0.1'].includes(base.hostname))) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('APP_BASE_URL must be a public HTTPS origin without credentials, query or fragment');
  }
}
module.exports = { config, validateConfig };
