'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {runCommand}=require('../../utils/child-process');
const SKIP_DIRS=new Set(['.git','node_modules','.dart_tool','.gradle','build','dist','coverage','tmp']);
async function listFiles(root,depth=0,maxDepth=30) {
  if(depth>maxDepth) return [];
  const output=[];
  for(const item of await fs.readdir(root,{withFileTypes:true})) {
    if(item.name.startsWith('.')&&item.name!=='.github') continue;
    if(item.isDirectory()) { if(!SKIP_DIRS.has(item.name)) output.push(...await listFiles(path.join(root,item.name),depth+1,maxDepth)); }
    else output.push(path.join(root,item.name));
  }
  return output;
}
async function findAppGradleFile(root) {
  for(const name of ['android/app/build.gradle','android/app/build.gradle.kts']) if(await fs.stat(path.join(root,name)).catch(()=>null)) return path.join(root,name);
  return null;
}
async function findProjectGradleFile(root) {
  for(const name of ['android/build.gradle','android/build.gradle.kts','android/settings.gradle','android/settings.gradle.kts']) if(await fs.stat(path.join(root,name)).catch(()=>null)) return path.join(root,name);
  return null;
}
async function findGradleWrapperProps(root) { const file=path.join(root,'android/gradle/wrapper/gradle-wrapper.properties'); return await fs.stat(file).catch(()=>null)?file:null; }
async function findGradleProperties(root) { const file=path.join(root,'android/gradle.properties'); return await fs.stat(file).catch(()=>null)?file:null; }
async function findPubspec(root) { const file=path.join(root,'pubspec.yaml'); return await fs.stat(file).catch(()=>null)?file:null; }
async function proactiveBaseFix(root) {
  const changed=[]; const pubspec=await findPubspec(root);
  if(pubspec) {
    const source=await fs.readFile(pubspec,'utf8');
    if(source.includes('\r\n')) { await fs.writeFile(pubspec,source.replace(/\r\n/g,'\n')); changed.push('pubspec.yaml: normalized line endings'); }
  }
  const gradle=await findAppGradleFile(root);
  if(gradle) {
    const source=await fs.readFile(gradle,'utf8');
    if(/com\.android\.(?:application|library)["']\s+version\s+["']8\./.test(source)&&!/^[ \t]*namespace\s/m.test(source)) {
      const manifest=await fs.readFile(path.join(root,'android/app/src/main/AndroidManifest.xml'),'utf8').catch(()=>'<manifest package="com.example.app">');
      const packageName=manifest.match(/package=["']([a-zA-Z0-9_.]+)["']/)?.[1]||'com.example.app';
      const updated=source.replace(/(android\s*\{)/,`$1\n    namespace "${packageName}"`);
      if(updated!==source) { await fs.writeFile(gradle,updated); changed.push(`${path.relative(root,gradle)}: added missing namespace`); }
    }
  }
  return {applied:changed.length>0,changed};
}
async function detectAndFix(root) {
  const absoluteRoot=path.resolve(root); const base=await proactiveBaseFix(absoluteRoot);
  const files=await listFiles(absoluteRoot); const jsFiles=files.filter(file=>/\.(js|cjs|mjs)$/.test(file)); const syntaxErrors=[];
  for(const file of jsFiles) {
    try { await runCommand(process.execPath,['--check',file],{cwd:absoluteRoot,timeoutMs:15000}); }
    catch(error) { syntaxErrors.push({file:path.relative(absoluteRoot,file),error:error.message.slice(0,1000)}); }
  }
  return {applied:base.applied,notes:base.changed,checkedFiles:files.length,syntaxErrors};
}
module.exports={detectAndFix,proactiveBaseFix,findAppGradleFile,findProjectGradleFile,findGradleWrapperProps,findGradleProperties,findPubspec,listFiles};
