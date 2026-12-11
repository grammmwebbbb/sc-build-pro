'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const TelegramBot = require('node-telegram-bot-api');
const { config, validateConfig } = require('./src/config/env');
const { openDatabase, closeDatabase } = require('./src/database/connection');
const { initializeDatabase } = require('./src/database');
const { PersistentQueue } = require('./src/queue/queue');
const { createBuildWorker } = require('./src/services/build-worker');
const logger = require('./src/utils/logger');

let queue;
let telegramBot;
let stopping = false;

async function ensureDirectories() {
  for (const dir of [path.dirname(config.databasePath), config.buildWorkspace, config.uploadsDir, config.artifactDir]) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await fs.chmod(dir, 0o700).catch(() => {});
  }
}

async function notifyOwner(message) {
  if (!telegramBot || !config.ownerChatId) return;
  try { await telegramBot.sendMessage(config.ownerChatId, logger.redact(String(message)).slice(0, 3500)); }
  catch (error) { logger.error('Worker owner notification failed', error); }
}

function waitForQueueIdle() {
  if (!queue || queue.active === 0) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      if (queue.active === 0) {
        queue.off('idle-check', done);
        resolve();
      }
    };
    queue.on('idle-check', done);
    done();
  });
}

async function shutdown(reason = 'shutdown') {
  if (stopping) return;
  stopping = true;
  logger.warn(`Build worker shutting down: ${reason}; active builds will be allowed to finish.`);
  if (queue) {
    const finished = await queue.stop({ timeoutMs: config.buildTimeoutMs + 60000 });
    if (!finished) {
      logger.warn('Worker shutdown wait window elapsed; keeping the process and database open until the active build exits.');
      await waitForQueueIdle();
      queue.releaseWorkerLock();
    }
  }
  closeDatabase();
  process.exitCode = 0;
}

async function main() {
  validateConfig();
  await ensureDirectories();
  const db = initializeDatabase(openDatabase());
  telegramBot = config.botToken ? new TelegramBot(config.botToken, { polling: false }) : null;
  queue = new PersistentQueue({
    db,
    concurrency: config.queueConcurrency,
    worker: createBuildWorker({ bot: telegramBot }),
    maxAttempts: config.queueMaxAttempts
  });
  queue.on('failed', async event => {
    const job = queue.get(event.id);
    if (telegramBot && job?.chat_id) {
      telegramBot.sendMessage(job.chat_id, `❌ Build gagal. Job ${job.id}\n${logger.redact(String(event.error)).slice(0, 2500)}`).catch(() => {});
    }
    await notifyOwner(`Build job ${event.id} failed: ${event.error}`);
  });
  queue.on('recovered', count => {
    if (count) {
      const message = `${count} job build terputus dan dipindahkan ke Failed; tidak di-requeue otomatis untuk menghindari build Gradle ganda. Periksa proses lama sebelum retry.`;
      logger.warn(message);
      notifyOwner(message).catch(() => {});
    }
  });
  queue.start();
  logger.info('SC Build Pro v7.0.0 build worker started', {
    node: process.version,
    pid: process.pid,
    concurrency: config.queueConcurrency,
    maxAttempts: config.queueMaxAttempts
  });
  await notifyOwner('SC Build Pro V7 build worker started.');
  return { queue, db };
}

process.on('SIGINT', () => shutdown('SIGINT').catch(error => logger.error('Worker shutdown failed', error)));
process.on('SIGTERM', () => shutdown('SIGTERM').catch(error => logger.error('Worker shutdown failed', error)));
process.on('uncaughtException', error => {
  logger.error('Build worker uncaught exception; stopping dispatch and draining active jobs', error);
  shutdown('uncaughtException').catch(failure => logger.error('Fatal worker shutdown failure', failure));
});
process.on('unhandledRejection', reason => {
  logger.error('Build worker unhandled rejection', reason instanceof Error ? reason : new Error(String(reason)));
});

if (require.main === module) main().catch(async error => {
  logger.error('Build worker startup failed', error);
  await shutdown('startup failure');
  process.exitCode = 1;
});

module.exports = { main, shutdown };
