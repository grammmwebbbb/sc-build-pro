'use strict';

const express=require('express');
const os=require('node:os');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {Transform}=require('node:stream');
const {createWriteStream}=require('node:fs');
const {pipeline}=require('node:stream/promises');
const {promisify}=require('node:util');
const statfs=promisify(require('node:fs').statfs);
const {openDatabase}=require('../../database/connection');
const {Repository}=require('../../database/repository');
const {LicenseService}=require('../../services/license/license');
const {config}=require('../../config/env');
const {requireAuth,requireRole}=require('../../middleware/security');
const {parseTelegramId,parseInteger,safeText,validateRepoUrl,validateAppName,validatePackageName,validateEndpoint}=require('../../utils/validators');
const {backupDatabase}=require('../../utils/backup');
const logger=require('../../utils/logger');
const {runCommand}=require('../../utils/child-process');
const {isSameProcess}=require('../../queue/queue');

let systemSnapshotCache = { at: 0, value: null };
function cpuTicks() {
  const cores = os.cpus();
  let idle = 0; let total = 0;
  for (const core of cores) {
    for (const value of Object.values(core.times)) total += value;
    idle += core.times.idle;
  }
  return { idle, total, cores };
}
async function readCpuUsage() {
  const before = cpuTicks();
  await new Promise(resolve => setTimeout(resolve, 150));
  const after = cpuTicks();
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  return total > 0 ? Math.max(0, Math.min(100, ((total - idle) / total) * 100)) : null;
}
async function directoryBytes(directory) {
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return 0; }
  let total = 0;
  for (const entry of entries.slice(0, 5000)) {
    if (!entry.isFile()) continue;
    const info = await fs.stat(path.join(directory, entry.name)).catch(() => null);
    if (info?.isFile()) total += info.size;
  }
  return total;
}
async function commandVersion(command, args, pattern = /.+/) {
  try {
    const result = await runCommand(command, args, { timeoutMs: 8000, maxOutputBytes: 128 * 1024 });
    return { available: true, version: result.output.split(/\r?\n/).find(line => pattern.test(line.trim()))?.trim() || 'available' };
  } catch (error) {
    return { available: false, version: null, error: String(error.message || error).slice(0, 180) };
  }
}
async function readSwap() {
  try {
    const content = await fs.readFile('/proc/meminfo', 'utf8');
    const values = Object.fromEntries([...content.matchAll(/^(SwapTotal|SwapFree):\s+(\d+)\s+kB$/gm)].map(match => [match[1], Number(match[2]) * 1024]));
    const totalBytes = values.SwapTotal || 0; const freeBytes = values.SwapFree || 0;
    return { totalBytes, freeBytes, usedBytes: Math.max(0, totalBytes - freeBytes) };
  } catch { return null; }
}
async function probeSystem(queue, db) {
  const now = Date.now();
  if (systemSnapshotCache.value && now - systemSnapshotCache.at < 5000) return systemSnapshotCache.value;
  const cpus = os.cpus(); const totalMemory = os.totalmem(); const freeMemory = os.freemem();
  const [cpuUsagePercent, swap, artifactBytes, disk, flutter, java, gradle] = await Promise.all([
    readCpuUsage(), readSwap(), directoryBytes(config.artifactDir),
    statfs(process.cwd()).then(info => ({ totalBytes: info.blocks * info.bsize, freeBytes: info.bavail * info.bsize, usedBytes: (info.blocks - info.bfree) * info.bsize })).catch(() => null),
    commandVersion(config.flutterBin, ['--version'], /^Flutter /),
    commandVersion('java', ['-version'], /^(openjdk|java) version/i),
    commandVersion('gradle', ['--version'], /^Gradle /)
  ]);
  const worker = db.prepare('SELECT pid,process_start_token,acquired_at FROM worker_locks WHERE name=?').get('build-worker');
  let workerHealth = { online: false, pid: null, since: null };
  if (worker) workerHealth = { online: isSameProcess(Number(worker.pid), worker.process_start_token), pid: Number(worker.pid), since: worker.acquired_at };
  const value = {
    hostname: os.hostname(), platform: os.platform(), arch: os.arch(), uptime: os.uptime(), processUptime: process.uptime(),
    cpu: { cores: cpus.length, model: cpus[0]?.model || 'unknown', load: os.loadavg(), usagePercent: cpuUsagePercent },
    memory: { totalBytes: totalMemory, freeBytes: freeMemory, usedBytes: totalMemory - freeMemory, processRss: process.memoryUsage().rss },
    swap, disk, artifacts: { bytes: artifactBytes }, toolchain: { flutter, java, gradle, androidSdk: { configured: Boolean(config.androidSdkRoot), present: config.androidSdkRoot ? await fs.access(config.androidSdkRoot).then(() => true).catch(() => false) : false } },
    database: { healthy: Boolean(db.prepare('SELECT 1 AS ok').get()?.ok) }, worker: workerHealth, queue: queue.stats(), time: new Date().toISOString()
  };
  systemSnapshotCache = { at: Date.now(), value };
  return value;
}

function createApiRouter({queue,bot,getBot}) {
  async function checkArtifactAvailability(job) {
    if (!job?.result?.artifactAvailable) return job;
    try {
      const raw = queue.get(job.id);
      if (!raw?.result_json) return { ...job, result: { ...job.result, artifactAvailable: false } };
      const result = JSON.parse(raw.result_json);
      const root = await fs.realpath(config.artifactDir);
      const artifact = await fs.realpath(path.resolve(String(result.artifactPath || '')));
      const relative = path.relative(root, artifact);
      if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return { ...job, result: { ...job.result, artifactAvailable: false } };
      const info = await fs.stat(artifact);
      return { ...job, result: { ...job.result, artifactAvailable: info.isFile() && info.size >= 1024 } };
    } catch {
      return { ...job, result: { ...job.result, artifactAvailable: false } };
    }
  }
  const router=express.Router(); const db=openDatabase(); const repository=new Repository(db); const licenseService=new LicenseService({db});
  router.get('/health',(_req,res)=>res.json({ok:true,service:'sc-build-pro',time:new Date().toISOString()}));
  router.use(requireAuth);
  router.get('/system',requireRole('Owner','Admin'),async(_req,res,next)=>{
    try { res.json(await probeSystem(queue, db)); }
    catch(error){next(error);}
  });
  router.get('/stats',(_req,res)=>{
    const users=db.prepare('SELECT COUNT(*) AS total,SUM(role=\'Premium\') AS premium,SUM(role=\'Reseller\') AS resellers,SUM(role=\'Free\') AS free FROM telegram_users').get();
    const jobs=db.prepare('SELECT status,COUNT(*) AS count FROM build_jobs GROUP BY status').all();
    const builds=db.prepare("SELECT key,value FROM app_stats WHERE key IN ('build_success','build_failed','legacy_success','legacy_failed')").all();
    res.json({users,jobs,builds});
  });
  router.get('/users',requireRole('Owner','Admin'),(req,res)=>{
    const limit=parseInteger(req.query.limit??100,{min:1,max:500,label:'limit'});const offset=parseInteger(req.query.offset??0,{min:0,max:1000000,label:'offset'});
    const users=repository.listUsers({limit,offset,role:req.query.role||undefined});
    const total=db.prepare('SELECT COUNT(*) AS total FROM telegram_users').get().total;
    res.json({users,total,limit,offset});
  });
  router.put('/users/:id',requireRole('Owner','Admin'),(req,res)=>{
    const id=parseTelegramId(req.params.id);const role=String(req.body?.role||'');
    if(!['Owner','Admin','Reseller','Premium','Free'].includes(role)) return res.status(400).json({error:'Invalid role'});
    if(req.authUser.role!=='Owner'&&['Owner','Admin'].includes(role)) return res.status(403).json({error:'Only Owner may grant Owner/Admin role'});
    const changes=db.prepare('UPDATE telegram_users SET role=?,is_blocked=? WHERE user_id=?').run(role,req.body?.blocked===true?1:0,id);
    if(!changes.changes) return res.status(404).json({error:'User not found'});
    db.prepare('INSERT INTO audit_logs(actor,action,target,detail_json) VALUES(?,?,?,?)').run(req.authUser.username,'user.update',id,JSON.stringify({role,blocked:req.body?.blocked===true}));
    res.json({ok:true});
  });
  router.post('/users/:id/credits',requireRole('Owner','Admin'),(req,res)=>{
    const id=parseTelegramId(req.params.id);const amount=parseInteger(req.body?.amount,{min:-1000000,max:1000000,label:'credit amount'});
    const user=repository.getUser(id);if(!user)return res.status(404).json({error:'User not found'});
    repository.addCredits(id,amount);res.json({ok:true,user:repository.getUser(id)});
  });
  router.delete('/users/:id',requireRole('Owner'),(req,res)=>{
    const id=parseTelegramId(req.params.id);const changes=db.prepare('DELETE FROM telegram_users WHERE user_id=?').run(id).changes;
    if(!changes)return res.status(404).json({error:'User not found'});res.json({ok:true});
  });
  router.get('/licenses',requireRole('Owner','Admin'),(_req,res)=>res.json({licenses:licenseService.list({limit:200})}));
  router.post('/licenses',requireRole('Owner','Admin'),(req,res)=>{
    const userId=parseTelegramId(req.body?.userId);const role=String(req.body?.role||'Premium');const days=parseInteger(req.body?.days,{min:1,max:3650,label:'license days'});
    if(req.authUser.role!=='Owner'&&role==='Admin')return res.status(403).json({error:'Only Owner may grant Admin licenses'});
    const issued=licenseService.issue({userId,role,days,features:Array.isArray(req.body?.features)?req.body.features:[],createdBy:req.authUser.username});
    res.status(201).json({license:issued});
  });
  router.delete('/licenses/:id',requireRole('Owner','Admin'),(req,res)=>res.json({revoked:licenseService.revoke(safeText(req.params.id,{max:64}))}));
  router.get('/products',(_req,res)=>res.json({products:db.prepare('SELECT * FROM products ORDER BY id DESC').all()}));
  router.post('/products',requireRole('Owner','Admin'),(req,res)=>{
    const name=safeText(req.body?.name,{max:140});const description=safeText(req.body?.description,{max:3000,allowEmpty:true});const price=parseInteger(req.body?.price,{min:0,max:1000000000,label:'price'});
    const result=db.prepare('INSERT INTO products(name,description,price,active) VALUES(?,?,?,1)').run(name,description,price);res.status(201).json({product:db.prepare('SELECT * FROM products WHERE id=?').get(result.lastInsertRowid)});
  });
  router.delete('/products/:id',requireRole('Owner','Admin'),(req,res)=>res.json({deleted:db.prepare('DELETE FROM products WHERE id=?').run(parseInteger(req.params.id,{min:1,label:'product id'})).changes>0}));
  router.post('/builds',async(req,res,next)=>{
    try {
      const kind=String(req.body?.kind||'flutter_build');const mode=String(req.body?.mode||'release');
      if(!['flutter_build','github_actions_build','web2apk'].includes(kind)||!['debug','release','aab'].includes(mode)) return res.status(400).json({error:'Invalid build kind or mode'});
      let payload;
      if(kind==='flutter_build') payload={repoUrl:validateRepoUrl(req.body?.repoUrl),branch:safeText(req.body?.branch||'main',{max:120}),mode};
      else if(kind==='github_actions_build') {
        if(!['Owner','Admin'].includes(req.authUser.role)) return res.status(403).json({error:'GitHub Actions dispatch is restricted to Owner/Admin'});
        payload={branch:safeText(req.body?.branch||config.githubBranch,{max:200}),mode,flavor:req.body?.flavor==='genetik'?'genetik':'normal'};
      } else payload={url:validateEndpoint(req.body?.url),appName:validateAppName(req.body?.appName),packageName:validatePackageName(req.body?.packageName),mode};
      const result=queue.enqueue({userId:req.authUser.id,chatId:null,kind,payload});
      res.status(202).json({job:{id:result.job.id,status:result.job.status,kind},position:result.position,estimatedSeconds:result.estimatedSeconds});
    }catch(error){next(error);}
  });
  router.post('/builds/upload',async(req,res,next)=>{
    let uploadPath;
    try {
      const allowedTypes=['application/zip','application/x-zip-compressed','application/octet-stream'];
      const contentType=String(req.get('content-type')||'').split(';')[0].trim().toLowerCase();
      if(!allowedTypes.includes(contentType)) return res.status(415).json({error:'Send a raw ZIP file using application/zip'});
      const maxBytes=100*1024*1024;
      const declared=Number(req.get('content-length')||0);
      if(declared>maxBytes) return res.status(413).json({error:'ZIP upload exceeds the 100 MB limit'});
      const mode=String(req.query.mode||'release');
      if(!['debug','release','aab'].includes(mode)) return res.status(400).json({error:'Mode must be debug, release or aab'});
      await fs.mkdir(config.uploadsDir,{recursive:true,mode:0o700});
      uploadPath=path.join(config.uploadsDir,`${crypto.randomUUID()}.zip`);
      let bytes=0;const prefix=Buffer.alloc(4);let prefixLength=0;
      const limiter=new Transform({transform(chunk,_encoding,callback){
        bytes+=chunk.length;
        if(bytes>maxBytes){const error=new Error('ZIP upload exceeds the 100 MB limit');error.code='UPLOAD_TOO_LARGE';callback(error);return;}
        if(prefixLength<4){const take=Math.min(4-prefixLength,chunk.length);chunk.copy(prefix,prefixLength,0,take);prefixLength+=take;}
        callback(null,chunk);
      }});
      await pipeline(req,limiter,createWriteStream(uploadPath,{flags:'wx',mode:0o600}));
      if(bytes<4||prefix[0]!==0x50||prefix[1]!==0x4b||![0x03,0x05,0x07].includes(prefix[2])) { await fs.rm(uploadPath,{force:true}).catch(()=>{}); uploadPath=null; return res.status(415).json({error:'Uploaded file is not a ZIP archive'}); }
      const result=queue.enqueue({userId:req.authUser.id,kind:'flutter_zip_build',payload:{zipPath:uploadPath,mode}});
      uploadPath=null;
      res.status(202).json({job:{id:result.job.id,status:result.job.status,kind:result.job.kind},position:result.position,estimatedSeconds:result.estimatedSeconds});
    }catch(error){
      if(uploadPath) await fs.rm(uploadPath,{force:true}).catch(()=>{});
      if(error.code==='UPLOAD_TOO_LARGE') return res.status(413).json({error:error.message});
      if(/queue is full|active build jobs/.test(error.message)) return res.status(429).json({error:error.message});
      next(error);
    }
  });
  router.get('/builds',async(req,res,next)=>{
    try {
      const rows=queue.list({limit:parseInteger(req.query.limit??50,{min:1,max:200,label:'limit'}),userId:req.authUser.role==='Owner'||req.authUser.role==='Admin'?null:req.authUser.id});
      const jobs=await Promise.all(rows.map(row=>checkArtifactAvailability(row)));
      res.json({jobs});
    } catch(error) { next(error); }
  });
  router.get('/builds/:id',async(req,res,next)=>{
    try {
      const job=queue.get(req.params.id);if(!job)return res.status(404).json({error:'Job not found'});
      if(!['Owner','Admin'].includes(req.authUser.role)&&job.user_id!==String(req.authUser.id))return res.status(403).json({error:'Access denied'});
      const presented=await checkArtifactAvailability(queue.presentJob(job));
      res.json({job:presented,position:queue.position(job.id)});
    } catch(error) { next(error); }
  });
  router.get('/builds/:id/logs',(req,res)=>{
    const job=queue.get(req.params.id);if(!job)return res.status(404).json({error:'Job not found'});
    if(!['Owner','Admin'].includes(req.authUser.role)&&job.user_id!==String(req.authUser.id))return res.status(403).json({error:'Access denied'});
    const after=parseInteger(req.query.after??0,{min:0,label:'log cursor'});res.json({logs:queue.getLogs(job.id,after,1000)});
  });
  router.post('/builds/:id/cancel',(req,res)=>{
    const changed=queue.cancel(req.params.id,req.authUser.id,['Owner','Admin'].includes(req.authUser.role));res.json({cancelled:changed});
  });
  router.post('/builds/:id/retry',(req,res)=>{
    const changed=queue.retry(req.params.id,req.authUser.id,['Owner','Admin'].includes(req.authUser.role));
    if(!changed) return res.status(409).json({error:'Job cannot be retried, or you do not have permission. Interrupted jobs require an Owner/Admin to confirm that no orphan Flutter/Gradle process is still running.'});
    res.status(202).json({retried:true,job:queue.presentJob(queue.get(req.params.id))});
  });
  router.get('/builds/:id/artifact',async(req,res,next)=>{
    try {
      const job=queue.get(req.params.id);
      if(!job) return res.status(404).json({error:'Job not found'});
      if(!['Owner','Admin'].includes(req.authUser.role)&&job.user_id!==String(req.authUser.id)) return res.status(403).json({error:'Access denied'});
      if(job.status!=='succeeded'||!job.result_json) return res.status(404).json({error:'Artifact is not available for this job'});
      let result; try { result=JSON.parse(job.result_json); } catch { return res.status(404).json({error:'Artifact metadata is invalid'}); }
      const storedArtifact=path.resolve(String(result.artifactPath||''));
      const root=await fs.realpath(config.artifactDir).catch(()=>null);
      const artifact=await fs.realpath(storedArtifact).catch(()=>null);
      if(!root||!artifact) return res.status(404).json({error:'Artifact file is missing'});
      const relative=path.relative(root,artifact);
      if(!relative||relative.startsWith(`..${path.sep}`)||relative==='..'||path.isAbsolute(relative)) return res.status(404).json({error:'Artifact is outside the configured artifact directory'});
      const info=await fs.stat(artifact).catch(()=>null);
      if(!info?.isFile()||info.size<1024) return res.status(404).json({error:'Artifact file is missing or invalid'});
      const extension=path.extname(artifact).toLowerCase();
      if(!['.apk','.aab','.zip'].includes(extension)) return res.status(415).json({error:'Unsupported artifact type'});
      const mime=extension==='.apk'?'application/vnd.android.package-archive':extension==='.aab'?'application/octet-stream':'application/zip';
      res.set({'Content-Type':mime,'Content-Length':String(info.size),'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'});
      res.download(artifact,`SC-BUILD-${job.id.slice(0,8)}${extension}`,error=>{if(error&&!res.headersSent)next(error);});
    }catch(error){next(error);}
  });
  router.get('/events',(req,res)=>{
    res.set({'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders?.();
    const send=(event,data,id=null)=>{if(!res.writableEnded)res.write(`${id===null?'':`id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);};
    const isAdmin=['Owner','Admin'].includes(req.authUser.role);
    let lastLogId=Number(req.get('last-event-id')||0);
    if(!Number.isSafeInteger(lastLogId)||lastLogId<0)lastLogId=0;
    let previousStats='';
    let previousJobs='';
    send('snapshot',{queue:queue.stats(),time:new Date().toISOString()});
    const poll=()=>{
      if(res.writableEnded)return;
      try{
        const stats=queue.stats();const statsJson=JSON.stringify(stats);
        if(statsJson!==previousStats){send('queue',stats);previousStats=statsJson;}
        const rows=queue.getLatestLogs(lastLogId,200,isAdmin?null:req.authUser.id);
        for(const row of rows){
          lastLogId=Math.max(lastLogId,row.id);
          send('build-log',{jobId:row.jobId,id:row.id,level:row.level,message:row.message,createdAt:row.createdAt},row.id);
        }
        const jobs=queue.list({userId:isAdmin?null:req.authUser.id,limit:100}).map(job=>({id:job.id,status:job.status,progress:job.progress,updated_at:job.updated_at}));
        const jobsJson=JSON.stringify(jobs);
        if(jobsJson!==previousJobs){send('build-progress',{jobs});previousJobs=jobsJson;}
      }catch(error){logger.warn('SSE poll failed',error.message);}
    };
    poll();
    const heartbeat=setInterval(()=>{res.write(': heartbeat\n\n');poll();},2000);
    req.on('close',()=>clearInterval(heartbeat));
  });
  router.get('/settings',requireRole('Owner','Admin'),(_req,res)=>res.json({settings:db.prepare('SELECT key,value_json,updated_at FROM app_settings ORDER BY key').all().map(row=>({...row,value_json:logger.redact(row.value_json)}))}));
  router.put('/settings/:key',requireRole('Owner'),(req,res)=>{
    const key=safeText(req.params.key,{max:80});if(!['maintenance_mode','default_credits','build_timeout_ms','queue_concurrency'].includes(key))return res.status(400).json({error:'Setting key cannot be changed through this route'});
    let value=req.body?.value;
    if(key==='maintenance_mode'&&typeof value!=='boolean')return res.status(400).json({error:'maintenance_mode must be boolean'});
    if(key==='default_credits'&&(!Number.isSafeInteger(value)||value<0||value>10000))return res.status(400).json({error:'default_credits must be an integer from 0 to 10000'});
    if(key==='build_timeout_ms'&&(!Number.isSafeInteger(value)||value<60000||value>7200000))return res.status(400).json({error:'build_timeout_ms must be between 60000 and 7200000'});
    if(key==='queue_concurrency'&&(!Number.isSafeInteger(value)||value<1||value>8))return res.status(400).json({error:'queue_concurrency must be between 1 and 8'});
    db.prepare('INSERT INTO app_settings(key,value_json) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,updated_at=CURRENT_TIMESTAMP').run(key,JSON.stringify(value));res.json({ok:true});
  });
  router.get('/autofix/history',requireRole('Owner','Admin'),(_req,res)=>res.json({runs:db.prepare('SELECT * FROM ai_fix_runs ORDER BY created_at DESC LIMIT 100').all()}));
  router.post('/database/backup',requireRole('Owner'),async(_req,res,next)=>{try{const deliveryBot=typeof getBot==='function'?getBot():bot;const result=await backupDatabase({bot:deliveryBot});res.json({ok:true,backup:pathBasename(result.path),bytes:result.bytes});}catch(error){next(error);}});
  return router;
}
function pathBasename(file){return require('node:path').basename(file);}
module.exports={createApiRouter};
