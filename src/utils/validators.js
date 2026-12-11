'use strict';

const {validateAppName,validatePackageName,validateEndpoint}=require('../services/flutter/modifier');
function parseTelegramId(value) { const text=String(value??''); if(!/^\d{1,24}$/.test(text)) throw new Error('Telegram ID must contain 1–24 digits'); return text; }
function parseInteger(value,{min=0,max=Number.MAX_SAFE_INTEGER,label='number'}={}) { const n=Number(value); if(!Number.isSafeInteger(n)||n<min||n>max) throw new Error(`Invalid ${label}`); return n; }
function safeText(value,{max=1000,allowEmpty=false}={}) { const text=String(value??'').normalize('NFKC').trim(); if((!allowEmpty&&!text)||text.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) throw new Error('Text input is invalid or too long'); return text; }
function validateRepoUrl(value) { const url=new URL(String(value||'')); if(url.protocol!=='https:'||url.hostname!=='github.com'||url.username||url.password||url.search||url.hash||!/^\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}(\.git)?$/.test(url.pathname)) throw new Error('A valid public GitHub repository URL is required'); return url.toString(); }
module.exports={parseTelegramId,parseInteger,safeText,validateRepoUrl,validateAppName,validatePackageName,validateEndpoint};
