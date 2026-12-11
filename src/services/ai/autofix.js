'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {callAi}=require('./providers');
const {sliceBuildLog}=require('./log-slicer');
const {runCommand}=require('../../utils/child-process');
const {config}=require('../../config/env');
const {openDatabase}=require('../../database/connection');
const logger=require('../../utils/logger');

function sanitizeBuildLogForAi(buildLog, maxChars = config.aiMaxLogChars) {
  return sliceBuildLog(logger.redact(buildLog), maxChars);
}

function extractPatch(text) {
  const value=String(text||'').trim().replace(/^```(?:diff|patch)?\s*/i,'').replace(/\s*```$/,'');
  if(!value.includes('diff --git ') && !value.startsWith('--- ')) throw new Error('AI response did not contain a unified diff; no files were modified');
  if(value.length>250000) throw new Error('AI-generated patch exceeded the allowed size');
  return value.endsWith('\n')?value:`${value}\n`;
}
function isAllowedAiPatchPath(rel) {
  if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.startsWith('/') || rel.includes('\0')) return false;
  const normalized = path.posix.normalize(rel);
  if (normalized !== rel || normalized.split('/').some(part => !part || part === '.' || part === '..')) return false;
  return /^(?:lib|test|integration_test)\/[A-Za-z0-9_.\/-]+\.dart$/.test(rel);
}

function getAiPatchPaths(patch) {
  if (/^(?:new|old) file mode 120000$/m.test(patch) || /^(?:rename from|rename to|copy from|copy to) /m.test(patch)) {
    throw new Error('AI patch may not create symlinks, rename or copy files');
  }
  const paths = [];
  for (const match of String(patch).matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) {
    const oldPath = match[1];
    const newPath = match[2];
    if (oldPath !== newPath || !isAllowedAiPatchPath(newPath)) {
      throw new Error('AI patch is limited to existing Dart files under lib/, test/ and integration_test/');
    }
    paths.push(newPath);
  }
  if (!paths.length || new Set(paths).size !== paths.length) throw new Error('AI patch file list is empty or ambiguous');
  return paths;
}

async function validateChangedFiles(projectDir, changedFiles, expectedPaths = []) {
  const root = await fs.realpath(projectDir);
  const expected = new Set(expectedPaths);
  for (const rel of changedFiles) {
    if (!isAllowedAiPatchPath(rel) || !expected.has(rel)) throw new Error('Patch attempted to modify a file outside the AI autofix allow-list');
    const absolute = path.resolve(root, rel);
    const relative = path.relative(root, absolute);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Patch attempted to write outside the project directory');
    const stat = await fs.lstat(absolute).catch(() => null);
    if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error('AI patch target must be a regular non-symlink file');
    const real = await fs.realpath(absolute);
    if (path.relative(root, real).startsWith(`..${path.sep}`)) throw new Error('Patch target resolves outside the project directory');
  }
  if (changedFiles.length !== expected.size || changedFiles.some(file => !expected.has(file))) throw new Error('Applied patch file list does not match the requested diff');
  const dartFiles = changedFiles.filter(file => file.endsWith('.dart'));
  if (dartFiles.length) {
    try { await runCommand('dart', ['analyze', ...dartFiles], { cwd: root, timeoutMs: 90000 }); }
    catch (error) { throw new Error(`Dart validation failed; patch was not accepted: ${error.message}`); }
  }
  await runCommand('git', ['diff', '--check'], { cwd: root, timeoutMs: 30000 });
}

async function aiSmartAutoFix(projectDir,buildLog,options={}) {
  if(!config.aiAutofixEnabled && options.force!==true) throw new Error('AI autofix is disabled. Set AI_AUTOFIX_ENABLED=true or use an Owner-authorized forced run.');
  const root=path.resolve(projectDir); const stat=await fs.stat(root).catch(()=>null);
  if(!stat?.isDirectory()) throw new Error('Project directory not found');
  const log=sanitizeBuildLogForAi(buildLog,config.aiMaxLogChars);
  const prompt=[
    {role:'system',content:'You are a senior Flutter/Android build engineer. Return only a minimal unified git diff patch. Never request secrets, change CI permissions, weaken security, add obfuscated payloads, or modify files outside the project. If the error cannot be fixed safely, explain that instead of inventing a patch.'},
    {role:'user',content:`Repair only the errors evidenced in this build log. Keep behavior compatible.\n\nBUILD LOG EXCERPT:\n${log}\n\nReturn a unified diff only. Do not include markdown fences.`}
  ];
  const runId=crypto.randomUUID(); let provider=null; let patchPath=null; let patchApplied=false;
  const record=(status,summary,details={})=>{
    try { openDatabase().prepare('INSERT INTO ai_fix_runs(id,user_id,job_id,provider,status,summary,details_json) VALUES(?,?,?,?,?,?,?)').run(runId,String(options.userId||'system'),options.jobId||null,provider,status,logger.redact(String(summary||'')).slice(0,500),logger.redact(JSON.stringify(details)).slice(0,12000)); }
    catch(error){logger.warn('Could not persist AI fix history',error.message);}
  };
  try {
    const ai=await callAi(prompt,{temperature:0.1,maxTokens:6000}); provider=ai.provider;
    const patch=extractPatch(ai.text);
    const expectedPaths=getAiPatchPaths(patch);
    patchPath=path.join(root,`.sc-ai-patch-${crypto.randomUUID()}.diff`); await fs.writeFile(patchPath,patch,{mode:0o600});
    await runCommand('git',['apply','--check',patchPath],{cwd:root,timeoutMs:30000});
    await runCommand('git',['apply','--whitespace=error',patchPath],{cwd:root,timeoutMs:30000}); patchApplied=true;
    const status=await runCommand('git',['status','--porcelain'],{cwd:root,timeoutMs:30000});
    const changedFiles=status.output.split(/\r?\n/).filter(Boolean).map(line=>line.slice(3)).filter(Boolean);
    await validateChangedFiles(root,changedFiles,expectedPaths);
    if(config.aiAutofixAutoCommit && options.allowCommit===true) {
      await runCommand('git',['add','--',...changedFiles],{cwd:root,timeoutMs:30000});
      await runCommand('git',['commit','-m','fix: apply validated AI build repair'],{cwd:root,timeoutMs:60000});
      if(config.aiAutofixAutoPush && options.allowPush===true) {
        const branch=(await runCommand('git',['branch','--show-current'],{cwd:root})).output.trim();
        if(!/^(main|master|release\/[A-Za-z0-9._-]+)$/.test(branch)) throw new Error('Automatic push is blocked for this branch name');
        await runCommand('git',['push','origin',branch],{cwd:root,timeoutMs:120000});
      }
    }
    record('validated',`Validated patch for ${changedFiles.length} file(s)`,{changedFiles,autoCommit:config.aiAutofixAutoCommit&&options.allowCommit===true});
    return {runId,provider,changedFiles,patchPath:null,validated:true,committed:config.aiAutofixAutoCommit&&options.allowCommit===true};
  } catch(error) {
    if(patchApplied&&patchPath) await runCommand('git',['apply','--reverse',patchPath],{cwd:root,timeoutMs:30000}).catch(()=>{});
    record('rejected',error.message,{error:String(error.stack||error).slice(0,8000)});
    throw error;
  } finally { if(patchPath)await fs.rm(patchPath,{force:true}); }
}
async function aiBaseAutoFix(projectDir,buildLog,options={}) { return aiSmartAutoFix(projectDir,buildLog,options); }
function isAiAutoFixConfigured() { return require('./providers').providers().length>0; }
module.exports={aiSmartAutoFix,aiBaseAutoFix,isAiAutoFixConfigured,sliceBuildLog,sanitizeBuildLogForAi,isAllowedAiPatchPath,getAiPatchPaths,validateChangedFiles};
