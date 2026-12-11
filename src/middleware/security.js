'use strict';

const crypto=require('node:crypto');
const {config}=require('../config/env');
const {verifyToken}=require('../utils/crypto');
const {openDatabase}=require('../database/connection');
const logger=require('../utils/logger');

function requireAuth(req,res,next) {
  try {
    let userId=req.session?.userId||null;
    if(!userId&&String(req.headers.authorization||'').startsWith('Bearer ')) userId=verifyToken(req.headers.authorization.slice(7),config.jwtSecret).sub;
    if(!userId) return res.status(401).json({error:'Authentication required'});
    const db=openDatabase(); const user=db.prepare('SELECT id,telegram_id,username,role,is_active FROM panel_users WHERE id=? OR telegram_id=?').get(Number(userId)||-1,String(userId));
    if(!user||!user.is_active) return res.status(401).json({error:'Session is invalid or account is disabled'});
    req.authUser={id:user.id,telegramId:user.telegram_id,username:user.username,role:user.role};
    next();
  } catch(error) { logger.warn('Authentication rejected',error.message); res.status(401).json({error:'Authentication token is invalid or expired'}); }
}
function requireRole(...roles) { return (req,res,next)=>{ if(!req.authUser) return res.status(401).json({error:'Authentication required'}); if(!roles.includes(req.authUser.role)) return res.status(403).json({error:'Insufficient permissions'}); next(); }; }
function attachCsrf(req,res,next) {
  if(req.path==='/webhooks/github'||req.path==='/telegram/webhook') return next();
  if(['GET','HEAD','OPTIONS'].includes(req.method)) return next();
  const token=String(req.get('x-csrf-token')||''); const expected=String(req.session?.csrfToken||'');
  if(!token||!expected) return res.status(403).json({error:'CSRF token required'});
  const a=Buffer.from(token);const b=Buffer.from(expected);
  if(a.length!==b.length||!crypto.timingSafeEqual(a,b)) return res.status(403).json({error:'CSRF token mismatch'});
  next();
}
function createCsrfToken(req) { if(!req.session.csrfToken) req.session.csrfToken=crypto.randomBytes(32).toString('base64url'); return req.session.csrfToken; }
module.exports={requireAuth,requireRole,attachCsrf,createCsrfToken};
