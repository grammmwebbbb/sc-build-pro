'use strict';

const express=require('express');
const session=require('express-session');
const helmet=require('helmet');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const {config}=require('../config/env');
const {SQLiteSessionStore}=require('../middleware/session-store');
const {webRateLimit}=require('../middleware/rate-limit');
const {attachCsrf}=require('../middleware/security');
const {createAuthRouter}=require('./auth');
const {createApiRouter}=require('./routes/api');
const {notFound,errorHandler}=require('../middleware/error-handler');
const logger=require('../utils/logger');
const {resolveTemporaryFileLink}=require('../services/temp-files');

function createWebServer({queue,bot=null,getBot=null}) {
  const app=express(); app.disable('x-powered-by'); app.set('trust proxy',config.isProduction?1:false);
  app.use((req,res,next)=>{res.locals.scriptNonce=crypto.randomBytes(18).toString('base64');next();});
  app.use(helmet({
    contentSecurityPolicy:false,
    crossOriginEmbedderPolicy:false,
    referrerPolicy:{policy:'strict-origin-when-cross-origin'}
  }));
  app.use((req,res,next)=>{
    const nonce=res.locals.scriptNonce;
    res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self' https://cdn.tailwindcss.com 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; font-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`);
    next();
  });
  app.use(express.json({limit:'2mb',verify:(req,_res,buffer)=>{req.rawBody=Buffer.from(buffer);}}));
  app.use(express.urlencoded({extended:false,limit:'16kb'}));
  app.use(session({
    name:'sc.sid',secret:config.sessionSecret||crypto.randomBytes(48).toString('base64url'),
    store:new SQLiteSessionStore(),resave:false,saveUninitialized:false,rolling:true,
    cookie:{httpOnly:true,secure:config.cookieSecure,sameSite:'strict',maxAge:8*60*60*1000,path:'/'}
  }));
  app.use(webRateLimit);
  app.get('/health',(_req,res)=>res.json({ok:true,service:'sc-build-pro',time:new Date().toISOString()}));
  app.get('/files/:token',async(req,res,next)=>{
    try {
      const shared=await resolveTemporaryFileLink(req.params.token);
      if(!shared)return res.status(404).send('Temporary file link is invalid or expired.');
      res.set({
        'Cache-Control':'private, no-store, max-age=0',
        'Content-Type':shared.contentType,
        'Content-Disposition':`inline; filename="${shared.fileName}"`,
        'X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; img-src 'self'; sandbox"
      });
      res.sendFile(shared.path,error=>{if(error&&!res.headersSent)next(error);});
    } catch(error){next(error);}
  });
  app.use('/api/auth',createAuthRouter());
  app.post('/api/telegram/webhook',(req,res)=>{
    const supplied=String(req.get('x-telegram-bot-api-secret-token')||'');
    const expected=config.telegramWebhookSecret;
    if(!expected||supplied.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(supplied),Buffer.from(expected))) return res.sendStatus(401);
    const telegramBot=typeof getBot==='function'?getBot():bot;
    if(!telegramBot||typeof telegramBot.processUpdate!=='function') return res.sendStatus(503);
    telegramBot.processUpdate(req.body);res.sendStatus(200);
  });
  app.post('/api/webhooks/github',(req,res)=>{
    if(!config.githubWebhookSecret) return res.sendStatus(503);
    const signature=String(req.get('x-hub-signature-256')||'');
    const expected=`sha256=${crypto.createHmac('sha256',config.githubWebhookSecret).update(req.rawBody||Buffer.alloc(0)).digest('hex')}`;
    const a=Buffer.from(signature);const b=Buffer.from(expected);
    if(a.length!==b.length||!crypto.timingSafeEqual(a,b)) return res.sendStatus(401);
    const event=String(req.get('x-github-event')||'');
    logger.info('Received GitHub webhook',event);
    res.json({ok:true,accepted:true,event});
  });
  app.use('/api',attachCsrf,createApiRouter({queue,bot,getBot}));
  const loginFile=path.resolve(__dirname,'../../views/login.html');
  const dashboardFile=path.resolve(__dirname,'../../views/dashboard.html');
  async function sendPage(file,res,next){
    try{
      const nonce=res.locals.scriptNonce;
      const html=(await fs.readFile(file,'utf8')).replace(/<script(?![^>]*\bsrc=)([^>]*)>/gi,(_match,attrs)=>`<script nonce="${nonce}"${attrs}>`);
      res.type('html').send(html);
    }catch(error){next(error);}
  }
  app.get('/login',(req,res,next)=>{ if(req.session.userId) return res.redirect('/'); return sendPage(loginFile,res,next); });
  app.get('/',(req,res,next)=>{ if(!req.session.userId) return res.redirect('/login'); return sendPage(dashboardFile,res,next); });
  app.use('/public',express.static(path.resolve(__dirname,'../../public'),{fallthrough:false,maxAge:config.isProduction?'1h':0,etag:true}));
  app.use(notFound); app.use(errorHandler);
  return app;
}
module.exports={createWebServer};
