'use strict';

const crypto=require('node:crypto');
const {config}=require('../../config/env');
const {openDatabase}=require('../../database/connection');
const {initializeDatabase,transaction}=require('../../database');
const ALLOWED_ROLES=new Set(['Premium','Reseller','Admin']);
const ROLE_RANK=Object.freeze({Free:1,Premium:2,Reseller:3,Admin:4,Owner:5});
function encode(value) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function safeEqual(a,b) { const left=Buffer.from(String(a)); const right=Buffer.from(String(b)); return left.length===right.length&&crypto.timingSafeEqual(left,right); }

class LicenseService {
  constructor({db=openDatabase(),secret=config.licenseSigningSecret}={}) {
    this.db=initializeDatabase(db); this.secret=secret;
  }
  assertSecret() { if(!this.secret||this.secret.startsWith('CHANGE_ME_')||this.secret.length<32) throw new Error('LICENSE_SIGNING_SECRET must be set to a random secret of at least 32 characters'); }
  signature(payload) { this.assertSecret(); return crypto.createHmac('sha256',this.secret).update(encode(payload)).digest('base64url'); }

  highestRole(roles) {
    return [...roles].sort((a,b)=>(ROLE_RANK[b]||0)-(ROLE_RANK[a]||0))[0] || 'Free';
  }

  syncPremiumRecord(userId, premiumRows) {
    const latestExpiry = premiumRows.reduce((max,row)=>Math.max(max,Number(row.expires_at)||0),0);
    if (latestExpiry > 0) {
      this.db.prepare("INSERT INTO premium_users(user_id,expires_at,source) VALUES(?,?,'license') ON CONFLICT(user_id) DO UPDATE SET expires_at=excluded.expires_at,source='license'")
        .run(String(userId),new Date(latestExpiry*1000).toISOString());
    } else {
      this.db.prepare("DELETE FROM premium_users WHERE user_id=? AND source='license'").run(String(userId));
    }
  }

  recalculateUserRole(userId, now = Math.floor(Date.now()/1000)) {
    const key=String(userId);
    const baseline=this.db.prepare('SELECT baseline_role,applied_role FROM license_role_baselines WHERE user_id=?').get(key);
    if(!baseline)return false;
    const user=this.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get(key);
    if(!user){this.db.prepare('DELETE FROM license_role_baselines WHERE user_id=?').run(key);return false;}
    // A role changed outside the license service is an explicit operator override; preserve it.
    if(user.role!==baseline.applied_role){
      this.db.prepare('DELETE FROM license_role_baselines WHERE user_id=?').run(key);
      const premiumRows=this.db.prepare("SELECT expires_at FROM licenses WHERE user_id=? AND role IN ('Premium','Reseller') AND status='active' AND expires_at>? ").all(key,now);
      this.syncPremiumRecord(key,premiumRows);
      return false;
    }
    const active=this.db.prepare('SELECT role,expires_at FROM licenses WHERE user_id=? AND status=\'active\' AND expires_at>?').all(key,now);
    const target=this.highestRole([baseline.baseline_role,...active.map(row=>row.role)]);
    this.db.prepare('UPDATE telegram_users SET role=? WHERE user_id=?').run(target,key);
    if(active.length){
      this.db.prepare('UPDATE license_role_baselines SET applied_role=? WHERE user_id=?').run(target,key);
    }else{
      this.db.prepare('DELETE FROM license_role_baselines WHERE user_id=?').run(key);
    }
    const premiumRows=active.filter(row=>['Premium','Reseller'].includes(row.role));
    this.syncPremiumRecord(key,premiumRows);
    return true;
  }

  issue({userId,role='Premium',days=30,features=[],createdBy}) {
    this.assertSecret();
    if(!/^[0-9]{1,24}$/.test(String(userId))) throw new Error('Invalid Telegram user ID');
    if(!ALLOWED_ROLES.has(role)) throw new Error('License role must be Premium, Reseller or Admin');
    if(!Number.isInteger(days)||days<1||days>3650) throw new Error('License duration must be between 1 and 3650 days');
    const issuedAt=Math.floor(Date.now()/1000); const expiresAt=issuedAt+days*86400;
    const payload={v:1,id:crypto.randomUUID(),userId:String(userId),role,issuedAt,expiresAt,features:[...new Set(features.map(String).filter(x=>/^[a-z0-9:_-]{1,60}$/i.test(x)))].slice(0,50)};
    const token=`sc1.${encode(payload)}.${this.signature(payload)}`;
    transaction(this.db,()=>{
      const key=payload.userId;
      let baseline=this.db.prepare('SELECT baseline_role,applied_role FROM license_role_baselines WHERE user_id=?').get(key);
      const user=this.db.prepare('SELECT role FROM telegram_users WHERE user_id=?').get(key);
      const currentRole=user?.role||'Free';
      if(baseline&&currentRole!==baseline.applied_role){
        this.db.prepare('DELETE FROM license_role_baselines WHERE user_id=?').run(key);
        baseline=null;
      }
      if(!baseline){
        this.db.prepare('INSERT INTO license_role_baselines(user_id,baseline_role,applied_role) VALUES(?,?,?)').run(key,currentRole,currentRole);
      }
      this.db.prepare('INSERT INTO licenses(id,user_id,role,issued_at,expires_at,features_json,signature,created_by,status) VALUES(?,?,?,?,?,?,?,?,\'active\')')
        .run(payload.id,payload.userId,payload.role,payload.issuedAt,payload.expiresAt,JSON.stringify(payload.features),token.split('.')[2],String(createdBy||'system'));
      this.recalculateUserRole(key,issuedAt);
    });
    return {token,payload};
  }

  verify(token,{allowExpired=false}={}) {
    const pieces=String(token||'').split('.'); if(pieces.length!==3||pieces[0]!=='sc1') throw new Error('Invalid license token format');
    let payload; try{payload=JSON.parse(Buffer.from(pieces[1],'base64url').toString('utf8'));}catch{throw new Error('License payload is invalid');}
    if(!payload||payload.v!==1||!payload.id||!payload.userId||!Number.isInteger(payload.expiresAt)) throw new Error('License payload is malformed');
    const expected=this.signature(payload); if(!safeEqual(expected,pieces[2])) throw new Error('License signature verification failed');
    const row=this.db.prepare('SELECT status,signature FROM licenses WHERE id=?').get(payload.id);
    if(!row||row.status==='revoked') throw new Error('License has been revoked or is unknown');
    if(row.signature!==pieces[2]) throw new Error('License signature does not match database record');
    if(!allowExpired&&payload.expiresAt<=Math.floor(Date.now()/1000)) throw new Error('License has expired');
    return payload;
  }

  revoke(id) {
    const row=this.db.prepare("SELECT user_id,role FROM licenses WHERE id=? AND status='active'").get(id);
    if(!row)return false;
    return transaction(this.db,()=>{
      const changed=this.db.prepare("UPDATE licenses SET status='revoked' WHERE id=? AND status='active'").run(id).changes>0;
      if(changed)this.recalculateUserRole(row.user_id);
      return changed;
    });
  }

  expireOverdue() {
    const now=Math.floor(Date.now()/1000);
    const rows=this.db.prepare("SELECT DISTINCT user_id FROM licenses WHERE status='active' AND expires_at<=?").all(now);
    if(!rows.length)return 0;
    return transaction(this.db,()=>{
      const expired=this.db.prepare("UPDATE licenses SET status='expired' WHERE status='active' AND expires_at<=?").run(now).changes;
      for(const row of rows)this.recalculateUserRole(row.user_id,now);
      return expired;
    });
  }

  list({limit=100}={}) { return this.db.prepare('SELECT id,user_id,role,issued_at,expires_at,status,created_by,created_at FROM licenses ORDER BY created_at DESC LIMIT ?').all(limit); }
}
module.exports={LicenseService};
