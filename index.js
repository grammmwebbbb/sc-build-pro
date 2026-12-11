'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const cron=require('node-cron');
const {config,validateConfig}=require('./src/config/env');
const {openDatabase,closeDatabase}=require('./src/database/connection');
const {initializeDatabase}=require('./src/database');
const {migrateLegacy}=require('./src/database/migrate');
const {bootstrapDashboardOwner}=require('./src/web/auth');
const {PersistentQueue}=require('./src/queue/queue');
const {createTelegramBot}=require('./src/bot/bot');
const {createWebServer}=require('./src/web/server');
const {LicenseService}=require('./src/services/license/license');
const {backupDatabase}=require('./src/utils/backup');
const {cleanupTemporaryFileLinks}=require('./src/services/temp-files');
const logger=require('./src/utils/logger');

let telegramBot=null;let queue=null;let httpServer=null;let shuttingDown=false;const scheduledTasks=[];
async function notifyOwner(message) {
  if(!telegramBot||!config.ownerChatId)return;
  try{await telegramBot.sendMessage(config.ownerChatId,`<b>SC BUILD PRO ALERT</b>\n<pre>${logger.redact(String(message||'')).slice(0,3500).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))}</pre>`,{parse_mode:'HTML'});}catch(error){logger.error('Owner notification failed',error);}
}
async function ensureDirectories() {
  for(const dir of [path.dirname(config.databasePath),config.backupDir,config.buildWorkspace,config.uploadsDir,config.artifactDir]) { await fs.mkdir(dir,{recursive:true,mode:0o700}); await fs.chmod(dir,0o700).catch(()=>{}); }
}
function parseDailyTime(value) {
  const match=String(value).match(/^(\d{1,2}):(\d{2})$/);if(!match)throw new Error('BACKUP_TIME must use HH:MM');
  const hour=Number(match[1]),minute=Number(match[2]);if(hour>23||minute>59)throw new Error('BACKUP_TIME is outside valid clock range');return {hour,minute};
}
function scheduleMaintenance(db) {
  const licenseService=new LicenseService({db});
  const {hour,minute}=parseDailyTime(config.backupTime);
  scheduledTasks.push(cron.schedule(`${minute} ${hour} * * *`,async()=>{
    try{await backupDatabase({bot:telegramBot,db});}catch(error){logger.error('Scheduled SQLite backup failed',error);await notifyOwner(error.message);}
  },{timezone:'Asia/Jakarta'}));
  scheduledTasks.push(cron.schedule('10 0 * * *',async()=>{
    try{const expired=licenseService.expireOverdue();if(expired)await notifyOwner(`${expired} license expired and user roles were recalculated.`);}catch(error){logger.error('License expiry job failed',error);await notifyOwner(error.message);}
  },{timezone:'Asia/Jakarta'}));
  scheduledTasks.push(cron.schedule('*/15 * * * *',async()=>{
    try{await cleanupTemporaryFileLinks();}catch(error){logger.warn('Temporary share cleanup failed',error.message);}
  },{timezone:'Asia/Jakarta'}));
  scheduledTasks.push(cron.schedule('40 3 * * *',async()=>{
    try{const cutoffs=[[config.uploadsDir,Date.now()-3*86400000],[config.artifactDir,Date.now()-config.artifactRetentionDays*86400000]];for(const [folder,cutoff] of cutoffs){for(const item of await fs.readdir(folder,{withFileTypes:true})){if(!item.isFile())continue;const file=path.join(folder,item.name);const stat=await fs.stat(file);if(stat.mtimeMs<cutoff)await fs.rm(file,{force:true});}}}catch(error){logger.warn('Temporary artifact cleanup failed',error.message);}
  },{timezone:'Asia/Jakarta'}));
  return licenseService;
}
async function shutdown(reason='shutdown',exitCode=0) {
  if(shuttingDown)return;shuttingDown=true;logger.warn(`Shutting down: ${reason}`);
  for(const task of scheduledTasks)task.stop();
  if(telegramBot&&telegramBot.isPolling())await telegramBot.stopPolling().catch(()=>{});
  if(httpServer)await new Promise(resolve=>httpServer.close(()=>resolve()));
  closeDatabase();
  process.exitCode=exitCode;
}
async function main() {
  validateConfig();await ensureDirectories();
  const db=initializeDatabase(openDatabase());
  if(config.autoMigrate) {
    const empty=db.prepare('SELECT (SELECT COUNT(*) FROM telegram_users)+(SELECT COUNT(*) FROM panel_users)+(SELECT COUNT(*) FROM products)+(SELECT COUNT(*) FROM migration_log) AS total').get().total===0;
    if(empty) {
      const report=migrateLegacy({from:config.legacyDataDir,db});
      logger.info('First-start JSON migration completed',report);
    }
  }
  await bootstrapDashboardOwner(db);
  // The queue API is shared through SQLite; the independent worker process executes jobs.
  queue=new PersistentQueue({db,concurrency:config.queueConcurrency,worker:async()=>{throw new Error('Build worker is not attached to the web process');}});
  const app=createWebServer({queue,getBot:()=>telegramBot});
  httpServer=await new Promise((resolve,reject)=>{const server=app.listen(config.port,config.host,()=>resolve(server));server.once('error',reject);});
  logger.info(`Web dashboard listening on ${config.host}:${config.port}`);
  try{telegramBot=await createTelegramBot({queue});}catch(error){logger.error('Telegram bot initialization failed',error);await notifyOwner(error.message);}
  const licenseService=scheduleMaintenance(db);licenseService.expireOverdue();
  if(config.isProduction&&!config.botToken)logger.warn('Production is running without BOT_TOKEN; Telegram bot features are disabled.');
  logger.info('SC Build Pro v7.0.0 web process started',{node:process.version,database:config.databasePath,queueConcurrency:config.queueConcurrency,telegramEnabled:Boolean(telegramBot)});
  await notifyOwner('SC Build Pro started successfully.');
  return {app,queue,bot:telegramBot,db};
}

process.on('unhandledRejection',reason=>{
  logger.error('Unhandled promise rejection',reason instanceof Error?reason:new Error(String(reason)));
  notifyOwner(`Unhandled promise rejection: ${String(reason?.stack||reason).slice(0,2500)}`).catch(()=>{});
});
process.on('uncaughtException',error=>{
  logger.error('Uncaught exception; service will exit for supervisor recovery',error);
  notifyOwner(`Fatal uncaught exception: ${String(error?.stack||error).slice(0,2500)}`).finally(()=>shutdown('uncaughtException',1)).catch(()=>{});
});
process.on('SIGINT',()=>shutdown('SIGINT',0).catch(error=>logger.error('Shutdown failure',error)));
process.on('SIGTERM',()=>shutdown('SIGTERM',0).catch(error=>logger.error('Shutdown failure',error)));

if(require.main===module)main().catch(async error=>{logger.error('Startup failed',error);await notifyOwner(`Startup failed: ${error.message}`);await shutdown('startup failure',1);});
module.exports={main,shutdown};
