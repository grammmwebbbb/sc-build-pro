'use strict';

const { config } = require('../../config/env');
const logger=require('../../utils/logger');
const keyOffsets=new Map();
function providers() {
  return [
    {name:'gemini',keys:config.geminiKeys,model:config.geminiModel,base:config.geminiApiBase,type:'gemini'},
    {name:'deepseek',keys:config.deepseekKeys,model:config.deepseekModel,base:config.deepseekApiBase,type:'openai'},
    {name:'groq',keys:config.groqKeys,model:config.groqModel,base:config.groqApiBase,type:'openai'},
    {name:'cerebras',keys:config.cerebrasKeys,model:config.cerebrasModel,base:config.cerebrasApiBase,type:'openai'}
  ].filter(provider=>provider.keys.length>0);
}
function rotatedKeys(provider) {
  const offset=keyOffsets.get(provider.name)||0;
  keyOffsets.set(provider.name,(offset+1)%provider.keys.length);
  return [...provider.keys.slice(offset),...provider.keys.slice(0,offset)];
}
async function readProviderResponse(response, maxBytes = 2 * 1024 * 1024) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (declared > maxBytes) {
    await response.body?.cancel?.().catch?.(() => {});
    const error = new Error('AI provider response exceeded the configured response limit');
    error.code = 'AI_RESPONSE_TOO_LARGE';
    throw error;
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        const error = new Error('AI provider response exceeded the configured response limit');
        error.code = 'AI_RESPONSE_TOO_LARGE';
        throw error;
      }
      chunks.push(Buffer.from(value));
    }
  } finally { try { reader.releaseLock(); } catch {} }
  return Buffer.concat(chunks, total).toString('utf8');
}
async function requestJson(url,options) {
  const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),config.aiRequestTimeoutMs); timer.unref?.();
  try {
    const response=await fetch(url,{...options,signal:controller.signal,redirect:'error'});
    const text=await readProviderResponse(response);
    let data;
    try{data=text?JSON.parse(text):{};}catch{data={error:{message:text.slice(0,500)}};}
    if(!response.ok) { const error=new Error(logger.redact(`AI provider returned HTTP ${response.status}: ${data.error?.message||data.message||'request failed'}`).slice(0,1000)); error.status=response.status; throw error; }
    return data;
  } finally {clearTimeout(timer);}
}
async function callProvider(provider,key,messages,{temperature=0.15,maxTokens=5000}={}) {
  if(provider.type==='gemini') {
    const url=`${provider.base.replace(/\/$/,'')}/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(key)}`;
    const parts=messages.map(message=>`${message.role.toUpperCase()}: ${message.content}`).join('\n\n');
    const data=await requestJson(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts:[{text:parts}]}],generationConfig:{temperature,maxOutputTokens:maxTokens}})});
    const text=data.candidates?.[0]?.content?.parts?.map(part=>part.text||'').join('\n').trim();
    if(!text) throw new Error('Gemini returned no text content');
    return text;
  }
  const url=`${provider.base.replace(/\/$/,'')}/chat/completions`;
  const data=await requestJson(url,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({model:provider.model,messages,temperature,max_tokens:maxTokens})});
  const text=data.choices?.[0]?.message?.content;
  if(typeof text!=='string'||!text.trim()) throw new Error(`${provider.name} returned no text content`);
  return text.trim();
}
async function callAi(messages,options={}) {
  const available=providers(); if(!available.length) throw new Error('No AI API key is configured. Configure one of GEMINI_API_KEYS, DEEPSEEK_API_KEYS, GROQ_API_KEYS or CEREBRAS_API_KEYS.');
  const errors=[];
  for(const provider of available) {
    for(const key of rotatedKeys(provider)) {
      try { return {provider:provider.name,text:await callProvider(provider,key,messages,options)}; }
      catch(error) { errors.push(`${provider.name}: ${String(error.message).slice(0,180)}`); logger.warn(`AI provider ${provider.name} failed; rotating credential/provider`,error.message); }
    }
  }
  throw new Error(`All configured AI providers failed: ${errors.join(' | ').slice(0,1200)}`);
}
module.exports={callAi,providers,rotatedKeys,readProviderResponse};
