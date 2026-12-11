'use strict';

const express=require('express');
const {openDatabase}=require('../database/connection');
const {hashPassword,verifyPassword,signToken}=require('../utils/crypto');
const {config}=require('../config/env');
const {createCsrfToken,attachCsrf}=require('../middleware/security');
const {authRateLimit}=require('../middleware/rate-limit');
const logger=require('../utils/logger');

async function bootstrapDashboardOwner(db=openDatabase()) {
  const existing=db.prepare("SELECT id FROM panel_users WHERE role='Owner' LIMIT 1").get();
  if(existing) return {created:false};
  if(!config.bootstrapAdminUsername||!config.bootstrapAdminPassword||config.bootstrapAdminPassword.startsWith('CHANGE_ME_')||config.bootstrapAdminPassword.length<16) {
    const message='No safe dashboard Owner credentials configured. Set BOOTSTRAP_ADMIN_USERNAME and a unique BOOTSTRAP_ADMIN_PASSWORD (at least 16 characters).';
    if(config.isProduction) throw new Error(message);
    logger.warn(message);return {created:false,missingCredentials:true};
  }
  if(!/^[a-zA-Z0-9_.-]{3,80}$/.test(config.bootstrapAdminUsername)) throw new Error('BOOTSTRAP_ADMIN_USERNAME contains unsupported characters');
  const passwordHash=await hashPassword(config.bootstrapAdminPassword);
  db.prepare("INSERT INTO panel_users(username,password_hash,role) VALUES(?,?,'Owner')").run(config.bootstrapAdminUsername,passwordHash);
  return {created:true,username:config.bootstrapAdminUsername};
}
function createAuthRouter() {
  const router=express.Router(); const db=openDatabase();
  router.get('/csrf',(req,res)=>res.json({csrfToken:createCsrfToken(req)}));
  router.use(attachCsrf);
  router.post('/login',authRateLimit,async(req,res,next)=>{
    try {
      const username=String(req.body?.username||'').trim(); const password=String(req.body?.password||'');
      if(username.length<3||username.length>80||password.length>200) return res.status(400).json({error:'Invalid username or password'});
      const user=db.prepare('SELECT id,username,password_hash,role,is_active FROM panel_users WHERE username=? COLLATE NOCASE').get(username);
      if(!user||!user.is_active||!(await verifyPassword(password,user.password_hash))) return res.status(401).json({error:'Invalid username or password'});
      await new Promise((resolve,reject)=>req.session.regenerate(error=>error?reject(error):resolve()));
      req.session.userId=String(user.id); req.session.role=user.role; req.session.username=user.username;
      const csrfToken=createCsrfToken(req);
      db.prepare('UPDATE panel_users SET updated_at=CURRENT_TIMESTAMP WHERE id=?').run(user.id);
      const jwt=config.jwtSecret.length>=32?signToken({sub:String(user.id),role:user.role},config.jwtSecret,8*3600):null;
      res.json({user:{id:user.id,username:user.username,role:user.role},csrfToken,jwt});
    } catch(error){next(error);}
  });
  router.post('/logout',(req,res,next)=>{
    req.session.destroy(error=>{if(error)return next(error);res.clearCookie('sc.sid',{httpOnly:true,sameSite:'strict',secure:config.cookieSecure});res.json({ok:true});});
  });
  router.get('/me',(req,res)=>{
    if(!req.session.userId) return res.status(401).json({error:'Authentication required'});
    const user=db.prepare('SELECT id,telegram_id,username,role FROM panel_users WHERE id=? AND is_active=1').get(Number(req.session.userId));
    if(!user) return res.status(401).json({error:'Session is invalid'});
    res.json({user:{id:user.id,telegramId:user.telegram_id,username:user.username,role:user.role}});
  });
  return router;
}
module.exports={createAuthRouter,bootstrapDashboardOwner};
