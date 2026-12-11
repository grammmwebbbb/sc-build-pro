'use strict';

const crypto=require('node:crypto');
const {promisify}=require('node:util');
const scrypt=promisify(crypto.scrypt);
async function hashPassword(password) {
  const value=String(password||''); if(value.length<12||value.length>200) throw new Error('Password must be between 12 and 200 characters');
  const salt=crypto.randomBytes(16); const derived=await scrypt(value,salt,64,{N:32768,r:8,p:1,maxmem:67108864});
  return `scrypt$32768$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}
async function verifyPassword(password,stored) {
  const parts=String(stored||'').split('$'); if(parts.length!==4||parts[0]!=='scrypt') return false;
  const cost=Number(parts[1]); if(cost!==32768) return false;
  try { const salt=Buffer.from(parts[2],'base64url'); const expected=Buffer.from(parts[3],'base64url'); const actual=await scrypt(String(password||''),salt,expected.length,{N:cost,r:8,p:1,maxmem:67108864}); return expected.length===actual.length&&crypto.timingSafeEqual(expected,actual); }
  catch { return false; }
}
function signToken(payload,secret,ttlSeconds=3600) {
  if(!secret||secret.length<32) throw new Error('JWT secret is not configured');
  const body=Buffer.from(JSON.stringify({...payload,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+ttlSeconds})).toString('base64url');
  const signature=crypto.createHmac('sha256',secret).update(body).digest('base64url'); return `${body}.${signature}`;
}
function verifyToken(token,secret) {
  const [body,signature,...extra]=String(token||'').split('.'); if(!body||!signature||extra.length) throw new Error('Malformed bearer token');
  const expected=crypto.createHmac('sha256',secret).update(body).digest('base64url');
  const a=Buffer.from(signature); const b=Buffer.from(expected); if(a.length!==b.length||!crypto.timingSafeEqual(a,b)) throw new Error('Invalid bearer token signature');
  const payload=JSON.parse(Buffer.from(body,'base64url').toString('utf8')); if(!Number.isInteger(payload.exp)||payload.exp<=Math.floor(Date.now()/1000)) throw new Error('Bearer token expired'); return payload;
}
module.exports={hashPassword,verifyPassword,signToken,verifyToken};
