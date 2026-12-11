'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const vm=require('node:vm');
const {Readable,Transform}=require('node:stream');
const {createWriteStream}=require('node:fs');
const {pipeline}=require('node:stream/promises');
const TelegramBot=require('node-telegram-bot-api');
const AdmZip=require('adm-zip');
const {config}=require('../config/env');
const {Repository}=require('../database/repository');
const {openDatabase}=require('../database/connection');
const {LicenseService}=require('../services/license/license');
const {callAi}=require('../services/ai/providers');
const {sliceBuildLog}=require('../services/ai/log-slicer');
const {scanUrlsInZip,scanDominantColors,scanIconTargets,replaceDomainInZip,replaceColorInZip,replaceIconInZip,replaceAppNameInZip,COLOR_PRESETS,isValidHex,validateEndpoint,validateAppName}=require('../services/flutter/modifier');
const {buildWebViewApp,buildUploadedZip}=require('../services/flutter/local-builder');
const {createTemporaryFileLink}=require('../services/temp-files');
const {detectImageFile}=require('../utils/file-type');
const logger=require('../utils/logger');
const {BoundedRateLimiter}=require('./guards');
const {claimTelegramCallback}=require('./callback-guard');
const {validateZipEntries}=require('../utils/zip-guard');

const CALLBACK_IDS=Object.freeze([
  'admin_panel','bug_report_cancel','bug_report_start','build','build_aab','build_debug','build_genetik_aab','build_genetik_debug','build_genetik_release','build_release','cancel','cancel_enc',
  'check_function_cancel','check_function_start','check_join','compress_base_cancel','compress_base_start','copy_tampilan_cancel','copy_tampilan_start',
  'enc_html','enc_html_base64','enc_html_decrypt','enc_html_obfuscate','enc_js','enc_menu','feedback_cancel','feedback_reply_cancel','feedback_start',
  'fix_base_cancel','fix_base_start','fix_function_cancel','fix_function_start','mod_color_start','mod_custom_color','mod_domain_start','mod_icon_start',
  'mod_name_start','owner_panel','owner_products','photo_url_cancel','photo_url_start','photo_url_upload','product_add','product_cancel',
  'product_cancel_payment','product_delete','product_noop','products','rename_all_name_start','reseller_panel','start','start_flutter_analyze','status',
  'test_function_cancel','test_function_start','web2apk'
]);
function escapeHtml(value){return String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));}
function parseCommand(text){const match=String(text||'').trim().match(/^\/([a-z0-9_]+)(?:@[^\s]+)?(?:\s+([\s\S]*))?$/i);return match?{name:match[1].toLowerCase(),args:match[2]||''}:null;}
function isAllowedUser(userId,db) {
  const id=String(userId); if(config.ownerId&&id===config.ownerId)return true;
  if(config.adminIds.includes(id))return true;
  const row=db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get(id);
  return row?.role==='Owner'||row?.role==='Admin';
}
function isOwner(userId){return Boolean(config.ownerId)&&String(userId)===config.ownerId;}
function getState(db,userId){const row=db.prepare('SELECT state_json,updated_at FROM user_states WHERE user_id=?').get(String(userId));if(!row)return null;const updated=Date.parse(String(row.updated_at||''));if(Number.isFinite(updated)&&Date.now()-updated>2*60*60*1000){clearState(db,userId);return null;}try{return JSON.parse(row.state_json);}catch{return null;}}
function setState(db,userId,state){db.prepare('INSERT INTO user_states(user_id,state_json) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET state_json=excluded.state_json,updated_at=CURRENT_TIMESTAMP').run(String(userId),JSON.stringify(state));}
function clearState(db,userId){db.prepare('DELETE FROM user_states WHERE user_id=?').run(String(userId));}
function mainKeyboard(){return {inline_keyboard:[
  [{text:'🚀 BUILD APK',callback_data:'build'},{text:'🌐 WEB TO APK',callback_data:'web2apk'}],
  [{text:'🎨 MODIFIKASI FLUTTER',callback_data:'mod_domain_start'},{text:'🗜 COMPRESS ZIP',callback_data:'compress_base_start'}],
  [{text:'🧪 CHECK / TEST CODE',callback_data:'check_function_start'},{text:'🛠 AI AUTOFIX',callback_data:'fix_function_start'}],
  [{text:'🖼 FOTO TO URL',callback_data:'photo_url_start'},{text:'🔐 HTML / JS TOOLS',callback_data:'enc_menu'}],
  [{text:'🛍 PRODUK',callback_data:'products'},{text:'📖 PANDUAN',callback_data:'help_menu'}],
  [{text:'📊 STATUS QUEUE',callback_data:'status'}]
]};}
function buildKeyboard(){return {inline_keyboard:[
  [{text:'Debug APK',callback_data:'build_debug'},{text:'Release APK',callback_data:'build_release'}],
  [{text:'Android App Bundle',callback_data:'build_aab'}],
  [{text:'Genetik Debug',callback_data:'build_genetik_debug'},{text:'Genetik Release',callback_data:'build_genetik_release'}],
  [{text:'Genetik AAB',callback_data:'build_genetik_aab'}],
  [{text:'GitHub Actions (configured repo)',callback_data:'github_actions_release'}],
  [{text:'GitHub Actions Debug',callback_data:'github_actions_debug'},{text:'GitHub Actions Release',callback_data:'github_actions_release'}],
  [{text:'GitHub Actions AAB',callback_data:'github_actions_aab'}],
  [{text:'Genetik Actions Release',callback_data:'github_actions_genetik_release'}],
  [{text:'Genetik Actions AAB',callback_data:'github_actions_genetik_aab'}],
  [{text:'Kembali',callback_data:'start'}]
]};}
function adminKeyboard(){return {inline_keyboard:[
  [{text:'👑 Owner panel',callback_data:'owner_panel'},{text:'🛍 Produk',callback_data:'owner_products'}],
  [{text:'📊 Build status',callback_data:'status'},{text:'⬅ Menu',callback_data:'start'}]
]};}

async function createTelegramBot({queue}={}) {
  if(!config.botToken) {logger.warn('BOT_TOKEN is empty; Telegram bot will stay disabled.');return null;}
  const bot=new TelegramBot(config.botToken,{polling:config.telegramPolling&&!config.telegramWebhookUrl,onlyFirstMatch:true});
  const db=openDatabase();const repository=new Repository(db);const licenseService=new LicenseService({db});
  const rateLimiter=new BoundedRateLimiter({windowMs:config.botUserRateLimitWindowMs,max:config.botUserRateLimitMax});
  const send=(chatId,text,options={})=>bot.sendMessage(chatId,logger.redact(String(text)).slice(0,4000),{parse_mode:'HTML',disable_web_page_preview:true,...options});
  const profileOf=message=>({name:[message.from?.first_name,message.from?.last_name].filter(Boolean).join(' '),username:message.from?.username||''});
  async function ensureUser(message){const user=repository.touchUser(message.from.id,profileOf(message));if(config.ownerId&&String(message.from.id)===config.ownerId&&user.role!=='Owner')db.prepare("UPDATE telegram_users SET role='Owner' WHERE user_id=?").run(String(message.from.id));return repository.getUser(message.from.id);}
  function permission(message){return isAllowedUser(message.from.id,db);}
  async function showStart(chatId,userId){const user=repository.getUser(userId);const credits=['Owner','Admin'].includes(user?.role)?'Unlimited':String(user?.credits??0);return send(chatId,`<b>SC BUILD PRO</b>\nBuild orchestration • Flutter • Web2APK • AI Autofix\n\n👤 ${escapeHtml(user?.name||'User')}\n🏷 Role: <b>${escapeHtml(user?.role||'Free')}</b>\n💳 Credit: <b>${credits}</b>\n\nPilih fitur yang mau dipakai:`,{reply_markup:mainKeyboard()});}
  async function queueMessage(chatId,userId,kind,payload){
    const charged=!isOwner(userId)&&!isAllowedUser(userId,db);
    if(charged&&!repository.chargeCredits(userId,kind==='web2apk'?2:1))throw new Error('Credit tidak cukup. Minta Owner menambahkan credit.');
    let result;
    try { result=queue.enqueue({userId,chatId,kind,payload}); }
    catch(error) {
      if(charged)repository.addCredits(userId,kind==='web2apk'?2:1);
      if(payload.zipPath)await fs.rm(payload.zipPath,{force:true}).catch(()=>{});
      if(payload.iconPath)await fs.rm(payload.iconPath,{force:true}).catch(()=>{});
      throw error;
    }
    await send(chatId,`✅ Job masuk antrean.\n🆔 <code>${result.job.id}</code>\n📍 Posisi: <b>${result.position}</b>\n⏱ Estimasi awal: ±${Math.ceil(result.estimatedSeconds/60)} menit.`,{reply_markup:{inline_keyboard:[[{text:'📊 Status',callback_data:'status'},{text:'❌ Batalkan',callback_data:'cancel'}]]}});
    return result;
  }
  async function downloadTelegramFile(fileId,extension='bin'){
    const link=await bot.getFileLink(fileId);const response=await fetch(link);if(!response.ok||!response.body)throw new Error('Telegram file download failed');
    const maxBytes=100*1024*1024;const declared=Number(response.headers.get('content-length')||0);if(declared>maxBytes)throw new Error('Upload exceeds the 100 MB limit');
    const folder=config.uploadsDir;await fs.mkdir(folder,{recursive:true,mode:0o700});await fs.chmod(folder,0o700).catch(()=>{});
    const destination=path.join(folder,`${crypto.randomUUID()}.${String(extension).replace(/[^a-z0-9]/gi,'').slice(0,8)||'bin'}`);
    let bytes=0;
    const limiter=new Transform({transform(chunk,_encoding,callback){bytes+=chunk.length;if(bytes>maxBytes){const error=new Error('Upload exceeds the 100 MB limit');error.code='UPLOAD_TOO_LARGE';callback(error);}else callback(null,chunk);}});
    try {await pipeline(Readable.fromWeb(response.body),limiter,createWriteStream(destination,{flags:'wx',mode:0o600}));if(!bytes)throw new Error('Telegram returned an empty file');return destination;}
    catch(error){await fs.rm(destination,{force:true}).catch(()=>{});throw error;}
  }
  async function createPhotoShare(fileId, chatId, label = 'Foto') {
    if(!config.appBaseUrl)return send(chatId,'Fitur Photo to URL membutuhkan APP_BASE_URL HTTPS yang mengarah ke server ini.');
    const downloaded=await downloadTelegramFile(fileId,'img');let finalPath=null;
    try {
      const imageType=await detectImageFile(downloaded);
      finalPath=path.join(config.uploadsDir,`${crypto.randomUUID()}.${imageType.extension}`);
      await fs.rename(downloaded,finalPath);
      const token=await createTemporaryFileLink(finalPath,{contentType:imageType.mimeType,fileName:path.basename(finalPath)});
      const link=`${config.appBaseUrl.replace(/\/$/,'')}/files/${token}`;
      return send(chatId,`${label} sementara (berlaku sekitar 1 jam):\n<a href="${escapeHtml(link)}">Buka ${label.toLowerCase()}</a>\n\nURL merespons dengan MIME ${imageType.mimeType} dan menampilkan gambar langsung di browser. Link acak ini tidak permanen.`);
    } catch(error) {
      await fs.rm(downloaded,{force:true}).catch(()=>{});
      if(finalPath) await fs.rm(finalPath,{force:true}).catch(()=>{});
      throw error;
    }
  }

  async function onIncomingDocument(message,state){
    const chatId=message.chat.id,userId=message.from.id;const doc=message.document;const filename=String(doc.file_name||'upload.bin');
    if(state?.flow==='build_zip'&&filename.toLowerCase().endsWith('.zip')){
      const file=await downloadTelegramFile(doc.file_id,'zip');clearState(db,userId);return queueMessage(chatId,userId,'flutter_zip_build',{zipPath:file,mode:state.mode||'release'});
    }
    if(state?.flow==='compress_zip'&&filename.toLowerCase().endsWith('.zip')){
      const file=await downloadTelegramFile(doc.file_id,'zip');const zip=new AdmZip(file);validateZipEntries(zip.getEntries());const out=file.replace(/\.zip$/i,'-compressed.zip');zip.writeZip(out,{compress:true,compressionLevel:9});clearState(db,userId);await bot.sendDocument(chatId,out,{caption:'✅ ZIP diproses dan dikompresi.'});return;
    }
    if(state?.flow==='check_code'&&/\.(js|cjs|mjs)$/i.test(filename)){
      const file=await downloadTelegramFile(doc.file_id,path.extname(filename).slice(1));clearState(db,userId);
      try{const {runCommand}=require('../utils/child-process');await runCommand(process.execPath,['--check',file],{cwd:path.dirname(file),timeoutMs:15000});await send(chatId,'✅ JavaScript syntax check: tidak ditemukan syntax error.');}
      catch(error){await send(chatId,`❌ Syntax check gagal:\n<pre>${escapeHtml(error.message.slice(-2500))}</pre>`);}finally{await fs.rm(file,{force:true});}return;
    }
    if(state?.flow==='copy_dart'&&filename.toLowerCase().endsWith('.dart')){
      const file=await downloadTelegramFile(doc.file_id,'dart');const source=await fs.readFile(file,'utf8');clearState(db,userId);
      try{const ai=await callAi([{role:'system',content:'Review this Flutter Dart UI source and explain its widget hierarchy, layout and visual properties in Indonesian. Do not claim to run it. Do not reproduce unrelated files.'},{role:'user',content:logger.redact(source).slice(0,24000)}],{maxTokens:3000});await send(chatId,`<b>Analisis UI (${escapeHtml(ai.provider)})</b>\n${escapeHtml(ai.text).slice(0,3500)}`);}catch(error){await send(chatId,`AI review gagal: ${escapeHtml(error.message)}`);}finally{await fs.rm(file,{force:true});}return;
    }
    if(state?.flow==='photo_to_url'){
      clearState(db,userId);
      return createPhotoShare(doc.file_id,chatId,'Gambar');
    }
    if(state?.flow==='flutter_mod_icon'){
      const inputZip=state.zipPath;const iconFile=await downloadTelegramFile(doc.file_id,path.extname(filename).slice(1)||'png');const outputZip=inputZip.replace(/\.zip$/i,'-modified.zip');
      const result=await replaceIconInZip(inputZip,iconFile,outputZip);clearState(db,userId);await bot.sendDocument(chatId,outputZip,{caption:`✅ Icon diperbarui pada ${result.changedFiles.length} target launcher.`});
      await fs.rm(inputZip,{force:true});await fs.rm(iconFile,{force:true});await fs.rm(outputZip,{force:true});return;
    }
    if(state?.flow==='web2apk_icon'&&['image/png','image/jpeg','image/webp'].includes(doc.mime_type)){
      const file=await downloadTelegramFile(doc.file_id,path.extname(filename).slice(1)||'png');state.iconPath=file;state.flow='web2apk_confirm';setState(db,userId,state);
      return send(chatId,'Icon diterima. Kirim <code>/skip</code> untuk memakai icon default, atau ketik <code>/buildnow</code> untuk mulai build.');
    }
    if(state?.flow==='flutter_mod_zip'&&filename.toLowerCase().endsWith('.zip')){
      const file=await downloadTelegramFile(doc.file_id,'zip');state.zipPath=file;
      if(state.mode==='domain') {state.urls=scanUrlsInZip(file);state.flow='flutter_mod_value';setState(db,userId,state);return send(chatId,`URL terdeteksi:\n${state.urls.slice(0,12).map((url,index)=>`${index+1}. <code>${escapeHtml(url)}</code>`).join('\n')||'Tidak ada URL yang terdeteksi.'}\n\nKirim URL lama yang ingin diganti, atau gunakan URL pertama.`);}
      if(state.mode==='color') {state.colors=scanDominantColors(file);state.flow='flutter_mod_value';setState(db,userId,state);return send(chatId,`Warna terdeteksi:\n${state.colors.slice(0,12).map(c=>`#${c.hex} (${c.count}x)`).join('\n')||'Tidak ada warna hex terdeteksi.'}\n\nKirim warna baru dengan format <code>#RRGGBB</code>.`);}
      if(state.mode==='icon') {state.flow='flutter_mod_icon';setState(db,userId,state);return send(chatId,'Kirim gambar icon PNG/JPG/WebP.');}
      if(state.mode==='name') {state.flow='flutter_mod_value';setState(db,userId,state);return send(chatId,'Kirim nama aplikasi baru (maksimal 40 karakter).');}
      clearState(db,userId);return send(chatId,'Mode modifikasi tidak valid.');
    }
    return send(chatId,'File diterima, tetapi tidak ada proses aktif. Tekan /start untuk memilih fitur.');
  }
  async function handleStateText(message,state){
    const chatId=message.chat.id,userId=message.from.id;const text=String(message.text||'').trim();
    if(text==='/skip'&&state.flow==='web2apk_icon') {state.iconPath=null;state.flow='web2apk_confirm';setState(db,userId,state);return send(chatId,'Icon default akan dipakai. Kirim <code>/buildnow</code> untuk memulai.');}
    if(text==='/buildnow'&&state.flow==='web2apk_confirm') {clearState(db,userId);return queueMessage(chatId,userId,'web2apk',{url:state.url,appName:state.appName,packageName:state.packageName,mode:state.mode||'release',iconPath:state.iconPath||null});}
    if(state.flow==='build_zip'&&/^https:\/\/github\.com\//i.test(text)) {
      clearState(db,userId);return queueMessage(chatId,userId,'flutter_build',{repoUrl:text,branch:'main',mode:state.mode||'release',flavor:state.flavor||'normal'});
    }
    if(state.flow==='web2apk_url') {
      state.url=validateEndpoint(text);state.flow='web2apk_name';setState(db,userId,state);return send(chatId,'Sekarang kirim nama aplikasi (maksimal 40 karakter).');
    }
    if(state.flow==='web2apk_name') {
      state.appName=validateAppName(text);const slug=state.appName.toLowerCase().replace(/[^a-z0-9]+/g,'').slice(0,24)||'app';state.packageName=`com.scbuild.${slug}`;
      state.flow='web2apk_icon';setState(db,userId,state);return send(chatId,`Nama: <b>${escapeHtml(state.appName)}</b>\nPackage: <code>${state.packageName}</code>\n\nKirim icon (opsional) atau ketik <code>/skip</code>.`);
    }
    if(state.flow==='feedback'||state.flow==='bug_report') {
      if(text.length<4||text.length>3000)return send(chatId,'Pesan harus sepanjang 4–3000 karakter.');
      const id=crypto.randomUUID();db.prepare('INSERT INTO user_reports(id,user_id,kind,message) VALUES(?,?,?,?)').run(id,String(userId),state.flow==='bug_report'?'bug':'feedback',text);clearState(db,userId);
      if(config.ownerChatId) await send(config.ownerChatId,`<b>Laporan ${state.flow}</b> <code>${id}</code>\nUser: <code>${userId}</code>\n${escapeHtml(text).slice(0,3000)}`).catch(()=>{});
      return send(chatId,`✅ Laporan diterima. ID: <code>${id}</code>`);
    }
    if(state.flow==='check_code_text') {
      clearState(db,userId);const {runCommand}=require('../utils/child-process');const file=path.resolve('./tmp',`check-${crypto.randomUUID()}.js`);await fs.writeFile(file,text,{mode:0o600});
      try{await runCommand(process.execPath,['--check',file],{timeoutMs:10000});return send(chatId,'✅ JavaScript syntax check lulus.');}
      catch(error){return send(chatId,`❌ Syntax check gagal:\n<pre>${escapeHtml(error.message.slice(-2000))}</pre>`);}finally{await fs.rm(file,{force:true});}
    }
    if(state.flow==='flutter_mod_value') {
      const inputZip=state.zipPath;const outputZip=inputZip.replace(/\.zip$/i,'-modified.zip');let result;
      if(state.mode==='domain') {const oldUrl=state.urls?.find(url=>url===text)||state.urls?.[0];if(!oldUrl)return send(chatId,'URL sumber tidak ditemukan. Kirim URL yang terdeteksi.');result=replaceDomainInZip(inputZip,oldUrl,text,outputZip);}
      else if(state.mode==='color') {const color=text.replace(/^#/,'');if(!isValidHex(color))return send(chatId,'Format warna tidak valid. Gunakan #RRGGBB.');const oldColor=state.colors?.[0]?.hex;if(!oldColor)return send(chatId,'Warna lama tidak ditemukan dalam source ZIP.');result=replaceColorInZip(inputZip,oldColor,color,outputZip);}
      else if(state.mode==='name') result=replaceAppNameInZip(inputZip,text,outputZip);
      else return send(chatId,'Modifikasi tidak dikenal.');
      clearState(db,userId);await bot.sendDocument(chatId,outputZip,{caption:`✅ Modifikasi selesai. File berubah: ${result.changedFiles.length}; total perubahan: ${result.totalOccurrences}.`});
      await fs.rm(inputZip,{force:true});await fs.rm(outputZip,{force:true});return;
    }
    return send(chatId,'Input tidak dikenali untuk proses aktif. Gunakan /cancel untuk membatalkan.');
  }
  async function runCommandMessage(message,command){
    const chatId=message.chat.id,userId=message.from.id;const args=command.args.split(/\s+/).filter(Boolean);const admin=permission(message);const user=await ensureUser(message);
    switch(command.name){
      case 'start': return showStart(chatId,userId);
      case 'owner': if(!isOwner(userId))return send(chatId,'⛔ Perintah ini khusus Owner.');return send(chatId,'<b>OWNER PANEL</b>\nKelola user, role, lisensi, produk dan build melalui dashboard web atau command owner.',{reply_markup:adminKeyboard()});
      case 'help':case 'panduan': return send(chatId,'<b>PANDUAN SC BUILD PRO</b>\n\n/build — pilih Debug/Release lalu kirim ZIP Flutter atau URL GitHub.\n/credit — lihat saldo.\n/redeem KODE — tukar kode credit.\n/owner — panel Owner (Owner saja).\n/cancel — batalkan input aktif.\n\nMenu utama berisi Web2APK, modifikasi Flutter, kompres ZIP, pemeriksaan kode, AI tools, dan produk.');
      case 'credit':case 'saldo': return send(chatId,`Saldo credit: <b>${['Owner','Admin'].includes(user.role)?'Unlimited':user.credits}</b>\nBiaya Build APK: 1 credit\nBiaya Web2APK: 2 credit`);
      case 'cancel': clearState(db,userId); return send(chatId,'✅ Proses input dibatalkan.');
      case 'build': setState(db,userId,{flow:'build_zip',mode:'release',flavor:'normal'}); return send(chatId,'Pilih konfigurasi build, lalu kirim ZIP Flutter atau URL GitHub.',{reply_markup:buildKeyboard()});
      case 'web2apk': setState(db,userId,{flow:'web2apk_url',mode:'release'}); return send(chatId,'Kirim URL website HTTPS yang ingin dijadikan APK.');
      case 'status': { const stats=queue.stats(); return send(chatId,`<b>BUILD QUEUE</b>\nQueued: ${stats.queued}\nRunning: ${stats.running}\nSuccess: ${stats.succeeded}\nFailed: ${stats.failed}\nConcurrency: ${stats.concurrency}`); }
      case 'redeem': if(!args[0])return send(chatId,'Format: <code>/redeem KODE</code>');try{const amount=repository.redeem(userId,args[0]);return send(chatId,`✅ Redeem berhasil. +${amount} credit.`);}catch(error){return send(chatId,`❌ ${escapeHtml(error.message)}`);}
      case 'gencode': {
        if(!admin)return send(chatId,'⛔ Hanya Owner/Admin yang dapat membuat kode redeem.');
        const credits=Number(args[0]);const maxUses=Number(args[1]);const code=args[2]||crypto.randomBytes(4).toString('hex').toUpperCase();
        if(!Number.isSafeInteger(credits)||credits<1||credits>100000||!Number.isSafeInteger(maxUses)||maxUses<1||maxUses>10000||!/^[A-Z0-9_-]{4,32}$/i.test(code))return send(chatId,'Format: <code>/gencode &lt;credit&gt; &lt;max_user&gt; [kode]</code>');
        repository.createRedeemCode({code,credits,maxUses,createdBy:userId});return send(chatId,`✅ Redeem code dibuat\nKode: <code>${code}</code>\nCredit: ${credits}\nKuota: ${maxUses}`);
      }
      case 'listcode': if(!admin)return send(chatId,'⛔ Akses ditolak.');{const codes=db.prepare('SELECT code,credits,max_uses,used_count,expires_at FROM redeem_codes ORDER BY created_at DESC LIMIT 50').all();return send(chatId,codes.length?codes.map(c=>`<code>${c.code}</code> — ${c.credits} cr — ${c.used_count}/${c.max_uses}`).join('\n'):'Belum ada kode redeem.');}
      case 'delcode': if(!admin)return send(chatId,'⛔ Akses ditolak.');if(!args[0])return send(chatId,'Format: /delcode KODE');return send(chatId,db.prepare('DELETE FROM redeem_codes WHERE code=?').run(args[0].toUpperCase()).changes?'✅ Kode dihapus.':'Kode tidak ditemukan.');
      case 'addcredit': if(!admin)return send(chatId,'⛔ Akses ditolak.');{const id=args[0],amount=Number(args[1]);if(!/^\d{1,24}$/.test(id||'')||!Number.isSafeInteger(amount)||amount<1||amount>100000)return send(chatId,'Format: /addcredit ID JUMLAH');repository.addCredits(id,amount);return send(chatId,`✅ ${amount} credit ditambahkan ke ${id}.`);}
      case 'adduser': if(!admin)return send(chatId,'⛔ Akses ditolak.');{const id=args[0];const role=({owner:'Owner',admin:'Admin',reseller:'Reseller',premium:'Premium',member:'Free',free:'Free'})[(args[1]||'free').toLowerCase()];if(!/^\d{1,24}$/.test(id||'')||!role)return send(chatId,'Format: /adduser ID role (admin/reseller/premium/member)');if(role==='Owner'&&!isOwner(userId))return send(chatId,'Hanya Owner dapat menetapkan Owner.');repository.touchUser(id);repository.setRole(id,role);return send(chatId,`✅ User ${id} ditetapkan sebagai ${role}.`);}
      case 'deluser': if(!admin)return send(chatId,'⛔ Akses ditolak.');{const username=String(args[0]||'').replace(/^@/,'');if(!username)return send(chatId,'Format: /deluser username');const id=db.prepare('SELECT user_id FROM telegram_users WHERE username=? COLLATE NOCASE').get(username);if(!id)return send(chatId,'User tidak ditemukan.');db.prepare('DELETE FROM telegram_users WHERE user_id=?').run(id.user_id);return send(chatId,`✅ User @${escapeHtml(username)} dihapus.`);}
      case 'listuser': if(!admin)return send(chatId,'⛔ Akses ditolak.');{const rows=db.prepare('SELECT user_id,name,username,role,credits FROM telegram_users ORDER BY joined_at DESC LIMIT 40').all();return send(chatId,rows.map(row=>`${row.user_id} — ${escapeHtml(row.name)} — @${escapeHtml(row.username)} — ${row.role} — ${row.credits} cr`).join('\n')||'Belum ada user.');}
      case 'address': if(!isOwner(userId))return send(chatId,'⛔ Khusus Owner.');{const target=args[0]||message.reply_to_message?.from?.id;if(!target)return send(chatId,'Format: /address ID');const row=repository.getUser(target);return send(chatId,row?`ID: <code>${row.user_id}</code>\nName: ${escapeHtml(row.name)}\nUsername: @${escapeHtml(row.username)}\nRole: ${row.role}`:'User tidak ditemukan.');}
      case 'broadcast':case 'forward': {
        if(!admin)return send(chatId,'⛔ Hanya Owner/Admin.');const reply=message.reply_to_message;if(!reply)return send(chatId,'Reply pesan lalu ketik /broadcast atau /forward.');
        const users=db.prepare('SELECT user_id FROM telegram_users WHERE is_blocked=0').all();let ok=0,failed=0;
        for(const target of users){try{await bot.forwardMessage(target.user_id,chatId,reply.message_id);ok++;}catch{failed++;}await new Promise(resolve=>setTimeout(resolve,35));}
        return send(chatId,`Broadcast selesai. Berhasil: ${ok}; gagal: ${failed}.`);
      }
      case 'premium': if(!isOwner(userId))return send(chatId,'⛔ Khusus Owner.');try{const issued=licenseService.issue({userId:args[0],role:'Premium',days:Number(args[1]||30),createdBy:userId});return send(chatId,`✅ Lisensi Premium dibuat.\n<code>${escapeHtml(issued.token)}</code>`);}catch(error){return send(chatId,`❌ ${escapeHtml(error.message)}`);}
      case 'owner_setup_github': if(!isOwner(userId))return send(chatId,'⛔ Khusus Owner.');return send(chatId,'Untuk menghubungkan GitHub, isi GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO dan workflow name di file .env server, lalu restart PM2. Jangan kirim token di chat.');
      default: return send(chatId,'Perintah tidak dikenal. Ketik /help atau /start.');
    }
  }
  async function handleCallback(query){
    const chatId=query.message?.chat?.id;const userId=query.from.id;const data=String(query.data||'');
    const answer=async(text='Diproses')=>bot.answerCallbackQuery(query.id,{text,show_alert:false}).catch(()=>{});
    await ensureUser({...query.message,from:query.from});
    if(!rateLimiter.allow(userId)&&!isAllowedUser(userId,db))return bot.answerCallbackQuery(query.id,{text:'Terlalu banyak request.',show_alert:true});
    try{
      if(data==='start'){clearState(db,userId);await answer();return showStart(chatId,userId);}
      if(data==='build'){setState(db,userId,{flow:'build_zip',mode:'release'});await answer();return send(chatId,'Kirim ZIP project Flutter (maks. 100 MB) atau URL repository GitHub publik. Pilih mode build:',{reply_markup:buildKeyboard()});}
      if(['build_debug','build_release','build_aab','build_genetik_debug','build_genetik_release','build_genetik_aab'].includes(data)){const mode=data.includes('debug')?'debug':data.includes('aab')?'aab':'release';const flavor=data.includes('genetik')?'genetik':'normal';setState(db,userId,{flow:'build_zip',mode,flavor});await answer();return send(chatId,`Mode ${mode.toUpperCase()} ${flavor.toUpperCase()} dipilih. Kirim ZIP project Flutter atau URL GitHub publik.`);}
      if(['github_actions_debug','github_actions_release','github_actions_aab','github_actions_genetik_release','github_actions_genetik_aab'].includes(data)){
        if(!isAllowedUser(userId,db)){await answer('Fitur ini khusus Owner/Admin.');return send(chatId,'⛔ Akses ditolak. GitHub Actions hanya dapat dijalankan oleh Owner/Admin.');}
        if(!claimTelegramCallback(db,query)){await answer('Tombol build ini sudah diproses.');return send(chatId,'Permintaan GitHub Actions dari tombol ini sudah pernah dimasukkan ke antrean. Gunakan menu baru untuk build berikutnya.');}
        const flavor=data.includes('genetik')?'genetik':'normal';
        const mode=data.includes('debug')?'debug':data.includes('aab')?'aab':'release';
        const configured=flavor==='genetik'?Boolean(config.githubGenetikToken&&config.githubGenetikOwner&&config.githubGenetikRepo):Boolean(config.githubToken&&config.githubOwner&&config.githubRepo);
        if(!configured){await answer('GitHub Actions belum dikonfigurasi.');return send(chatId,'GitHub Actions belum siap. Owner perlu mengatur token, owner, repo, dan workflow di .env.');}
        await answer('Build GitHub Actions dimasukkan antrean.');
        return queueMessage(chatId,userId,'github_actions_build',{mode,flavor});
      }
      if(data==='web2apk'){setState(db,userId,{flow:'web2apk_url',mode:'release'});await answer();return send(chatId,'Kirim URL website HTTPS yang ingin dijadikan aplikasi Android.');}
      if(data==='status'){await answer();const s=queue.stats();return send(chatId,`<b>BUILD QUEUE</b>\nQueued: ${s.queued}\nRunning: ${s.running}\nSuccess: ${s.succeeded}\nFailed: ${s.failed}\nConcurrency: ${s.concurrency}`);}
      if(data==='cancel'){const latest=queue.list({userId,limit:10}).find(job=>job.status==='queued');const cancelled=latest?queue.cancel(latest.id,userId,false):false;await answer();return send(chatId,cancelled?`Job <code>${latest.id}</code> dibatalkan.`:'Tidak ada job antrean yang bisa dibatalkan.');}
      if(data==='help_menu'){await answer();return send(chatId,'Gunakan Build APK untuk kirim ZIP atau GitHub repo. Web2APK membuat Flutter WebView app. Modifikasi menerima ZIP Flutter. Code check memeriksa syntax JavaScript. Credit dan redeem dapat dikelola dengan command.');}
      if(data==='admin_panel'||data==='owner_panel'){if(!isAllowedUser(userId,db))return answer('Akses ditolak');await answer();return send(chatId,'<b>ADMIN / OWNER PANEL</b>\nGunakan /listuser, /adduser, /deluser, /addcredit, /gencode, /listcode, /delcode. Pengaturan lanjutan tersedia di dashboard.',{reply_markup:adminKeyboard()});}
      if(data==='reseller_panel'){await answer();return send(chatId,'Panel reseller: gunakan /credit untuk melihat saldo. Untuk lisensi, hubungi Owner.');}
      if(data==='owner_products'){if(!isOwner(userId))return answer('Khusus Owner');await answer();const products=db.prepare('SELECT id,name,price,active FROM products ORDER BY id DESC').all();return send(chatId,`<b>PRODUK</b>\n${products.map(p=>`${p.id}. ${escapeHtml(p.name)} — Rp${p.price}`).join('\n')||'Belum ada produk.'}\n\nTambah produk melalui dashboard Owner.`);}
      if(data==='products'){await answer();const products=db.prepare('SELECT id,name,description,price FROM products WHERE active=1 ORDER BY id DESC').all();if(!products.length)return send(chatId,'Belum ada produk yang tersedia.');return send(chatId,products.map(p=>`<b>${escapeHtml(p.name)}</b> — Rp${p.price}\n${escapeHtml(p.description)}`).join('\n\n'));}
      if(data==='product_noop')return answer('Belum ada item');
      if(data==='compress_base_start'){setState(db,userId,{flow:'compress_zip'});await answer();return send(chatId,'Kirim file ZIP yang mau dikompresi.');}
      if(data==='compress_base_cancel'||data==='check_function_cancel'||data==='test_function_cancel'||data==='fix_function_cancel'||data==='fix_base_cancel'||data==='copy_tampilan_cancel'||data==='photo_url_cancel'||data==='feedback_cancel'||data==='bug_report_cancel'||data==='cancel_enc'){clearState(db,userId);await answer();return showStart(chatId,userId);}
      if(data==='check_function_start'||data==='start_flutter_analyze'||data==='test_function_start'){setState(db,userId,{flow:'check_code'});await answer();return send(chatId,'Kirim file JavaScript (.js/.cjs/.mjs) untuk syntax check.');}
      if(data==='fix_function_start'||data==='fix_base_start'){await answer();return send(chatId,'AI Autofix berjalan pada build workspace setelah log build tersedia. Kirim URL GitHub melalui dashboard Build agar pipeline dapat mengumpulkan log dan mengusulkan patch yang divalidasi.');}
      if(data==='copy_tampilan_start'){setState(db,userId,{flow:'copy_dart'});await answer();return send(chatId,'Kirim file Dart (.dart) yang ingin dianalisis struktur UI-nya.');}
      if(data==='photo_url_start'||data==='photo_url_upload'){setState(db,userId,{flow:'photo_to_url'});await answer();return send(chatId,'Kirim foto atau dokumen gambar. Link Telegram yang dikembalikan bersifat sementara, bukan hosting permanen.');}
      if(data==='mod_domain_start'||data==='mod_color_start'||data==='mod_icon_start'||data==='mod_name_start'||data==='rename_all_name_start'){
        const mode=data==='mod_domain_start'?'domain':data==='mod_color_start'?'color':data==='mod_icon_start'?'icon':'name';setState(db,userId,{flow:'flutter_mod_zip',mode});await answer();return send(chatId,`Kirim ZIP project Flutter untuk modifikasi ${mode}.`);
      }
      if(data==='mod_custom_color'){await answer();return send(chatId,'Kirim warna dalam format #RRGGBB setelah mengunggah ZIP dan memilih menu warna.');}
      if(data.startsWith('mod_preset_')){const key=data.slice('mod_preset_'.length);const hex=COLOR_PRESETS[key];await answer();return send(chatId,hex?`Preset ${key}: #${hex}. Pilih menu modifikasi warna lalu masukkan nilai tersebut.`:'Preset warna tidak ditemukan.');}
      if(data.startsWith('mod_pickurl_')){await answer();return send(chatId,'Kirim URL lama yang terdeteksi saat scan ZIP.');}
      if(data==='enc_menu'){await answer();return send(chatId,'<b>HTML / JS TOOLS</b>',{reply_markup:{inline_keyboard:[[{text:'HTML Base64',callback_data:'enc_html_base64'},{text:'HTML Obfuscate',callback_data:'enc_html_obfuscate'}],[{text:'HTML Decode',callback_data:'enc_html_decrypt'},{text:'JS Encode',callback_data:'enc_js'}],[{text:'Back',callback_data:'start'}]]}});}
      if(data==='enc_html'||data==='enc_js'){setState(db,userId,{flow:'encode_text',mode:data});await answer();return send(chatId,'Kirim teks/kode yang ingin diproses.');}
      if(['enc_html_base64','enc_html_obfuscate','enc_html_decrypt'].includes(data)){setState(db,userId,{flow:'encode_text',mode:data});await answer();return send(chatId,'Kirim teks HTML untuk proses encoding/decoding.');}
      if(data.startsWith('enc_js_')){setState(db,userId,{flow:'encode_text',mode:data});await answer();return send(chatId,'Kirim source JavaScript yang ingin di-encode.');}
      if(data==='feedback_start'||data==='bug_report_start'){const flow=data==='feedback_start'?'feedback':'bug_report';setState(db,userId,{flow});await answer();return send(chatId,'Kirim pesan laporan (4–3000 karakter).');}
      if(data.startsWith('bug_accept_')||data.startsWith('bug_reject_')){if(!isAllowedUser(userId,db))return answer('Akses ditolak');const id=data.slice(data.indexOf('_',4)+1);const status=data.startsWith('bug_accept_')?'accepted':'rejected';db.prepare('UPDATE user_reports SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,id);return answer('Status laporan diperbarui');}
      if(data==='product_add'||data==='product_delete'){if(!isOwner(userId))return answer('Khusus Owner');return answer('Kelola produk melalui dashboard web.');}
      if(data==='product_cancel'||data==='product_cancel_payment')return answer('Pembayaran dibatalkan');
      if(data.startsWith('product_buy_')||data.startsWith('product_pay_dana_')||data.startsWith('product_pay_qr_')){await answer();return send(chatId,'Pembayaran produk memerlukan konfirmasi Owner melalui dashboard. Jangan mengirim PIN atau OTP.');}
      if(data.startsWith('product_acc_')||data.startsWith('product_reject_')){if(!isOwner(userId))return answer('Khusus Owner');return answer('Approval order membutuhkan order ID yang valid.');}
      if(data.startsWith('feedback_reply_'))return answer('Fitur balas laporan tersedia dari panel dashboard.');
      if(data==='check_join'){await answer();return showStart(chatId,userId);}
      return answer('Callback tidak dikenali. Ketik /start.');
    }catch(error){logger.error('Telegram callback error',error);await answer('Proses gagal');return send(chatId,`❌ ${escapeHtml(error.message)}`).catch(()=>{});}
  }
  bot.on('message',async message=>{
    if(!message.from||message.from.is_bot||!message.chat)return;
    try{
      await ensureUser(message);
      const command=parseCommand(message.text);
      if(command){
        if(!isOwner(message.from.id)&&!rateLimiter.allow(message.from.id))return send(message.chat.id,'Terlalu banyak request. Coba lagi sebentar.');
        const activeState=getState(db,message.from.id);
        if(['skip','buildnow'].includes(command.name)&&activeState)return await handleStateText(message,activeState);
        return await runCommandMessage(message,command);
      }
      const state=getState(db,message.from.id);
      if(message.document)return await onIncomingDocument(message,state);
      if(message.photo?.length&&state?.flow==='photo_to_url'){
        clearState(db,message.from.id);
        return createPhotoShare(message.photo.at(-1).file_id,message.chat.id,'Foto');
      }
      if(message.photo?.length&&state?.flow==='web2apk_icon'){const iconId=message.photo.at(-1).file_id;state.iconPath=await downloadTelegramFile(iconId,'jpg');state.flow='web2apk_confirm';setState(db,message.from.id,state);return send(message.chat.id,'Icon diterima. Ketik /buildnow untuk mulai build.');}
      if(message.photo?.length&&state?.flow==='flutter_mod_icon'){const iconId=message.photo.at(-1).file_id;const iconFile=await downloadTelegramFile(iconId,'jpg');const outputZip=state.zipPath.replace(/\.zip$/i,'-modified.zip');const result=await replaceIconInZip(state.zipPath,iconFile,outputZip);clearState(db,message.from.id);await bot.sendDocument(message.chat.id,outputZip,{caption:`✅ Icon diperbarui pada ${result.changedFiles.length} target launcher.`});await fs.rm(state.zipPath,{force:true});await fs.rm(iconFile,{force:true});await fs.rm(outputZip,{force:true});return;}
      if(state?.flow==='encode_text'){
        const source=String(message.text||'');if(source.length>50000)return send(message.chat.id,'Teks melebihi batas 50 KB.');clearState(db,message.from.id);let output;
        if(state.mode==='enc_html_base64'||state.mode==='enc_html'||state.mode==='enc_js')output=Buffer.from(source,'utf8').toString('base64');
        else if(state.mode==='enc_html_decrypt') {try{output=Buffer.from(source,'base64').toString('utf8');}catch{return send(message.chat.id,'Base64 tidak valid.');}}
        else if(state.mode==='enc_html_obfuscate')output=source.replace(/\s+/g,' ').trim();
        else output=Buffer.from(source,'utf8').toString('hex');
        if(output.length>3800) {const file=path.resolve('./tmp',`encoded-${crypto.randomUUID()}.txt`);await fs.writeFile(file,output);await bot.sendDocument(message.chat.id,file,{caption:'Hasil encoding'});await fs.rm(file,{force:true});}
        else return send(message.chat.id,`<pre>${escapeHtml(output)}</pre>`);
        return;
      }
      if(state)return await handleStateText(message,state);
    }catch(error){logger.error('Telegram message handler failed',error);await send(message.chat.id,`❌ ${escapeHtml(error.message).slice(0,1000)}`).catch(()=>{});}
  });
  bot.on('callback_query',query=>handleCallback(query).catch(error=>logger.error('Callback dispatch failed',error)));
  bot.on('polling_error',error=>logger.error('Telegram polling error',error));
  bot.on('webhook_error',error=>logger.error('Telegram webhook error',error));
  if(config.telegramWebhookUrl){await bot.setWebHook(config.telegramWebhookUrl,{secret_token:config.telegramWebhookSecret,drop_pending_updates:false});}
  try{await bot.setMyCommands([{command:'start',description:'Membuka menu utama'},{command:'help',description:'Panduan fitur'},{command:'credit',description:'Lihat saldo credit'}]);if(config.ownerId)await bot.setChatMenuButton({chat_id:Number(config.ownerId),menu_button:{type:'commands'}});}catch(error){logger.warn('Telegram command menu sync failed',error.message);}
  return bot;
}

module.exports={createTelegramBot,CALLBACK_IDS,parseCommand,escapeHtml};
