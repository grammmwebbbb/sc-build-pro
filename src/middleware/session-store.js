'use strict';

const session=require('express-session');
const {openDatabase}=require('../database/connection');
const {initializeDatabase}=require('../database');

class SQLiteSessionStore extends session.Store {
  constructor({db=openDatabase(),cleanupIntervalMs=15*60*1000}={}) {
    super(); this.db=initializeDatabase(db);
    this.insert=this.db.prepare('INSERT INTO web_sessions(sid,session_json,expires_at) VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE SET session_json=excluded.session_json,expires_at=excluded.expires_at');
    this.select=this.db.prepare('SELECT session_json,expires_at FROM web_sessions WHERE sid=?');
    this.remove=this.db.prepare('DELETE FROM web_sessions WHERE sid=?');
    this.timer=setInterval(()=>this.db.prepare('DELETE FROM web_sessions WHERE expires_at<=?').run(Date.now()),cleanupIntervalMs); this.timer.unref?.();
  }
  get(sid,callback) {
    try { const row=this.select.get(sid); if(!row||row.expires_at<=Date.now()) { this.remove.run(sid); return callback(null,null); } callback(null,JSON.parse(row.session_json)); }
    catch(error){callback(error);}
  }
  set(sid,sess,callback=()=>{}) {
    try { const expires=sess.cookie?.expires?new Date(sess.cookie.expires).getTime():Date.now()+86400000; this.insert.run(sid,JSON.stringify(sess),expires); callback(null); }
    catch(error){callback(error);}
  }
  touch(sid,sess,callback=()=>{}) {
    try { const expires=sess.cookie?.expires?new Date(sess.cookie.expires).getTime():Date.now()+86400000; this.db.prepare('UPDATE web_sessions SET expires_at=? WHERE sid=?').run(expires,sid); callback(null); }
    catch(error){callback(error);}
  }
  destroy(sid,callback=()=>{}) { try{this.remove.run(sid);callback(null);}catch(error){callback(error);} }
  clear(callback=()=>{}) { try{this.db.exec('DELETE FROM web_sessions');callback(null);}catch(error){callback(error);} }
  close() { clearInterval(this.timer); }
}
module.exports={SQLiteSessionStore};
