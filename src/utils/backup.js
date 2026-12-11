'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {config}=require('../config/env');
const {openDatabase}=require('../database/connection');
const logger=require('./logger');

async function backupDatabase({bot=null,db=openDatabase()}={}) {
  await fs.mkdir(config.backupDir,{recursive:true,mode:0o700});
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  const output=path.join(config.backupDir,`sc-build-${stamp}.sqlite`);
  if(typeof db.backup==='function') await db.backup(output);
  else {
    db.pragma('wal_checkpoint(FULL)');
    await fs.copyFile(config.databasePath,output);
  }
  await fs.chmod(output,0o600);
  const info=await fs.stat(output);
  logger.info('SQLite backup created',path.basename(output),`${info.size} bytes`);
  if(bot&&config.ownerChatId) {
    try { await bot.sendDocument(config.ownerChatId,output,{caption:`SC Build Pro database backup\n${new Date().toISOString()}\n${info.size} bytes`}); }
    catch(error) { logger.error('Telegram database backup delivery failed',error); }
  }
  const cutoff=Date.now()-config.backupRetentionDays*86400000;
  const files=await fs.readdir(config.backupDir,{withFileTypes:true});
  for(const entry of files) if(entry.isFile()&&/^sc-build-.*\.sqlite$/.test(entry.name)) {
    const file=path.join(config.backupDir,entry.name); const stat=await fs.stat(file);
    if(stat.mtimeMs<cutoff) await fs.rm(file,{force:true});
  }
  return {path:output,bytes:info.size};
}
module.exports={backupDatabase};
