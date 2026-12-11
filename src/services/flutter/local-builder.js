'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateIconBuffer } = require('./modifier');
const { config } = require('../../config/env');
const { withWorkspace, runWithRetry, runCommand } = require('../../utils/child-process');
const { gitCloneRepository } = require('../github/client');
const { validateAppName, validatePackageName, validateEndpoint } = require('./modifier');
const { validateZipEntries } = require('../../utils/zip-guard');

function normalizeGitHubRepository(repoUrl) {
  try {
    const parsed = new URL(String(repoUrl));
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
    const parts = parsed.pathname.replace(/^\//, '').replace(/\.git$/i, '').replace(/\/+$/, '').split('/');
    if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_.-]+$/.test(part))) return null;
    return `${parts[0]}/${parts[1]}`.toLowerCase();
  } catch { return null; }
}

function isTrustedSigningRepository(repoUrl, allowlist = config.androidTrustedSigningRepos) {
  const normalized = normalizeGitHubRepository(repoUrl);
  return Boolean(normalized && Array.isArray(allowlist) && allowlist.includes(normalized));
}

function escapeJavaProperty(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/([=:#!])/g, '\\$1').replace(/ /g, '\\ ').replace(/\r/g, '').replace(/\n/g, '');
}

async function tuneGradleForConstrainedHost(projectDir) {
  const androidDir = path.join(projectDir, 'android');
  const gradleFile = path.join(androidDir, 'gradle.properties');
  await fs.mkdir(androidDir, { recursive: true, mode: 0o700 });
  const original = await fs.readFile(gradleFile, 'utf8').catch(() => '');
  const managed = new Map([
    ['org.gradle.jvmargs', `-Xmx${config.gradleHeapMb}m -XX:MaxMetaspaceSize=512m -XX:ReservedCodeCacheSize=128m -Dfile.encoding=UTF-8`],
    ['org.gradle.workers.max', String(config.gradleWorkers)],
    ['org.gradle.parallel', 'false'],
    ['org.gradle.daemon', 'false'],
    ['org.gradle.vfs.watch', 'false'],
    ['kotlin.compiler.execution.strategy', 'in-process']
  ]);
  const kept = original.split(/\r?\n/).filter(line => {
    const match = line.match(/^\s*([A-Za-z0-9_.-]+)\s*=/);
    return !match || !managed.has(match[1]);
  });
  const result = `${kept.join('\n').trim()}\n\n# SC Build Pro V7 conservative ARM64/PRoot defaults\n${[...managed].map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
  await fs.writeFile(gradleFile, result, { mode: 0o600 });
  return { heapMb: config.gradleHeapMb, workers: config.gradleWorkers };
}

async function resolveUploadPath(filePath, label) {
  if (!filePath || !path.isAbsolute(filePath)) throw new Error(`${label} path must be absolute`);
  const root = await fs.realpath(config.uploadsDir).catch(() => null);
  const absolute = await fs.realpath(filePath).catch(() => null);
  if (!root || !absolute) throw new Error(`${label} file is missing`);
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error(`${label} must be inside the configured upload workspace`);
  const info = await fs.stat(absolute);
  if (!info.isFile()) throw new Error(`${label} must be a regular file`);
  return { absolute, info };
}

async function configureReleaseSigning(projectDir, settings = config) {
  const values = [settings.androidKeystorePath, settings.androidKeystorePassword, settings.androidKeyAlias, settings.androidKeyPassword];
  if (values.every(value => !String(value || '').trim())) return { enabled: false };
  if (values.some(value => !String(value || '').trim())) throw new Error('Release signing requires ANDROID_KEYSTORE_PATH, ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD together');
  if ([settings.androidKeystorePassword, settings.androidKeyPassword, settings.androidKeyAlias].some(value => /[\r\n\0]/.test(String(value)))) throw new Error('Android signing values cannot contain line breaks or NUL bytes');
  const keystore = path.resolve(String(settings.androidKeystorePath));
  const info = await fs.stat(keystore).catch(() => null);
  if (!info?.isFile() || info.size < 64 || info.size > 64 * 1024 * 1024) throw new Error('ANDROID_KEYSTORE_PATH must reference a valid keystore file under 64 MB');
  const androidDir = path.join(projectDir, 'android');
  const groovy = path.join(androidDir, 'app', 'build.gradle');
  const kotlin = path.join(androidDir, 'app', 'build.gradle.kts');
  const gradle = await fs.stat(groovy).catch(() => null) ? groovy : (await fs.stat(kotlin).catch(() => null) ? kotlin : null);
  if (!gradle) throw new Error('Android app Gradle file not found; cannot configure release signing safely');
  const marker = '// SC_BUILD_PRO_SIGNING_CONFIG';
  let source = await fs.readFile(gradle, 'utf8');
  const properties = [
    `storeFile=${escapeJavaProperty(keystore)}`,
    `storePassword=${escapeJavaProperty(settings.androidKeystorePassword)}`,
    `keyAlias=${escapeJavaProperty(settings.androidKeyAlias)}`,
    `keyPassword=${escapeJavaProperty(settings.androidKeyPassword)}`,
    ''
  ].join('\n');
  const propertiesPath = path.join(androidDir, 'key.properties');
  await fs.mkdir(androidDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(propertiesPath, properties, { mode: 0o600 });
  await fs.chmod(propertiesPath, 0o600);
  if (!source.includes(marker)) {
    const snippet = gradle.endsWith('.kts') ? `\n${marker}\nval scBuildKeyFile = rootProject.file("key.properties")\nif (scBuildKeyFile.exists()) {\n    val scBuildKey = java.util.Properties().apply { load(scBuildKeyFile.inputStream()) }\n    android {\n        signingConfigs {\n            create("scBuildRelease") {\n                keyAlias = scBuildKey.getProperty("keyAlias")\n                keyPassword = scBuildKey.getProperty("keyPassword")\n                storeFile = file(scBuildKey.getProperty("storeFile"))\n                storePassword = scBuildKey.getProperty("storePassword")\n            }\n        }\n        buildTypes { getByName("release") { signingConfig = signingConfigs.getByName("scBuildRelease") } }\n    }\n}\n` : `\n${marker}\ndef scBuildKeyFile = rootProject.file('key.properties')\nif (scBuildKeyFile.exists()) {\n    def scBuildKey = new Properties()\n    scBuildKey.load(new FileInputStream(scBuildKeyFile))\n    android {\n        signingConfigs {\n            create('scBuildRelease') {\n                keyAlias scBuildKey['keyAlias']\n                keyPassword scBuildKey['keyPassword']\n                storeFile file(scBuildKey['storeFile'])\n                storePassword scBuildKey['storePassword']\n            }\n        }\n        buildTypes { release { signingConfig signingConfigs.getByName('scBuildRelease') } }\n    }\n}\n`;
    source += snippet;
    await fs.writeFile(gradle, source, { mode: 0o600 });
  }
  return { enabled: true, propertiesPath, gradlePath: gradle };
}

async function runFlutterBuild(projectDir, mode, { onLine = () => {}, progress = () => {}, userId = 'system', jobId = null, signal } = {}) {
  const collected = [];
  const capture = (line, stream) => {
    collected.push(String(line));
    if (collected.length > 1200) collected.splice(0, collected.length - 1200);
    onLine(line, stream);
  };
  const build = async () => {
    const gradleSettings = await tuneGradleForConstrainedHost(projectDir);
    onLine(`Gradle resource profile: heap=${gradleSettings.heapMb}MB, workers=${gradleSettings.workers}, daemon=off`, 'stdout');
    progress(25, 'Resolving Flutter dependencies');
    await runWithRetry(config.flutterBin, ['pub', 'get'], { cwd: projectDir, timeoutMs: config.buildTimeoutMs, onLine: capture, retries: 1, signal });
    progress(60, mode === 'aab' ? 'Building Android App Bundle' : `Building Android APK (${mode})`);
    const args = mode === 'aab' ? ['build', 'appbundle', '--release', '--no-pub'] : ['build', 'apk', `--${mode}`, '--no-pub'];
    await runWithRetry(config.flutterBin, args, { cwd: projectDir, timeoutMs: config.buildTimeoutMs, onLine: capture, retries: 0, signal });
  };
  try { await build(); return { autofix: false }; }
  catch (firstError) {
    if (firstError.name === 'AbortError' || signal?.aborted || !config.aiAutofixEnabled) throw firstError;
    progress(62, 'Build failed; preparing guarded AI Autofix');
    const gitDirectory = path.join(projectDir, '.git');
    if (!await fs.stat(gitDirectory).catch(() => null)) {
      await runCommand('git', ['init', '--quiet'], { cwd: projectDir, timeoutMs: 30000 });
      await runCommand('git', ['add', '--all'], { cwd: projectDir, timeoutMs: 30000 });
      await runCommand('git', ['-c', 'user.name=SC Build Pro', '-c', 'user.email=sc-build-pro@localhost', 'commit', '--quiet', '--allow-empty', '-m', 'baseline: uploaded Flutter project'], { cwd: projectDir, timeoutMs: 60000 });
    }
    const safeLog = require('../../utils/logger').redact([...collected, firstError.message].join('\n'))
      .replace(/gh[pousr]_[A-Za-z0-9_]{20,}/g, '[REDACTED_TOKEN]')
      .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]');
    const { aiSmartAutoFix } = require('../ai/autofix');
    const fix = await aiSmartAutoFix(projectDir, safeLog, { userId, jobId, allowCommit: false, allowPush: false });
    if (!fix.validated) throw new Error('AI Autofix did not pass validation; the original build error remains.');
    progress(72, `AI patch validated by ${fix.provider}; retrying Flutter build`);
    await build();
    return { autofix: true, autofixRunId: fix.runId, provider: fix.provider, changedFiles: fix.changedFiles };
  }
}


async function validateAndroidArtifact(filePath) {
  const info = await fs.stat(filePath).catch(() => null);
  if (!info?.isFile() || info.size < 1024) throw new Error('Android build reported success but the expected APK/AAB artifact is missing or too small');
  const handle = await fs.open(filePath, 'r');
  try {
    const signature = Buffer.alloc(4);
    await handle.read(signature, 0, 4, 0);
    if (signature[0] !== 0x50 || signature[1] !== 0x4b) throw new Error('Android artifact does not have a ZIP container signature');
  } finally { await handle.close(); }
  await runCommand('unzip', ['-tqq', filePath], { cwd: path.dirname(filePath), timeoutMs: 60000, maxOutputBytes: 64 * 1024 });
  const listing = await runCommand('unzip', ['-Z1', filePath], { cwd: path.dirname(filePath), timeoutMs: 60000, maxOutputBytes: 2 * 1024 * 1024 });
  const entries = new Set(listing.output.split(/\r?\n/).map(value => value.trim()).filter(Boolean));
  const isAab = path.extname(filePath).toLowerCase() === '.aab';
  if (isAab ? !entries.has('base/manifest/AndroidManifest.xml') : !entries.has('AndroidManifest.xml')) {
    throw new Error(isAab ? 'AAB is missing base/manifest/AndroidManifest.xml' : 'APK is missing AndroidManifest.xml');
  }
  return { ...info, containerValidated: true, manifestValidated: true, signatureVerification: 'not-available-without-apksigner' };
}

async function buildRepository({ repoUrl, branch = 'main', mode = 'release', onLine = () => {}, progress = () => {}, userId = 'system', jobId = null, signal }) {
  if (!['debug','release','aab'].includes(mode)) throw new Error('Build mode must be debug, release or aab');
  return withWorkspace('flutter-build', async workspace => {
    const projectDir = path.join(workspace, 'project');
    progress(5, 'Cloning Flutter repository');
    await gitCloneRepository(repoUrl, projectDir, branch, onLine, signal);
    const stat = await fs.stat(path.join(projectDir,'pubspec.yaml')).catch(()=>null);
    if (!stat?.isFile()) throw new Error('Repository does not contain a Flutter pubspec.yaml at its root');
    const signing = isTrustedSigningRepository(repoUrl) ? await configureReleaseSigning(projectDir) : { enabled: false };
    if (['release','aab'].includes(mode) && !signing.enabled) onLine('Operator release signing is withheld for repositories outside ANDROID_TRUSTED_SIGNING_REPOS; Flutter default signing behavior will apply.', 'stderr');
    const autofix = await runFlutterBuild(projectDir, mode, { onLine, progress, userId, jobId, signal });
    const artifactPath = mode === 'aab'
      ? path.join(projectDir, 'build', 'app', 'outputs', 'bundle', 'release', 'app-release.aab')
      : path.join(projectDir, 'build', 'app', 'outputs', 'flutter-apk', mode === 'release' ? 'app-release.apk' : 'app-debug.apk');
    const apkStat = await validateAndroidArtifact(artifactPath);
    const artifactDir = config.artifactDir; await fs.mkdir(artifactDir,{recursive:true,mode:0o700});
    const extension = mode === 'aab' ? 'aab' : 'apk';
    const outputPath = path.join(artifactDir,`${crypto.randomUUID()}-${mode}.${extension}`);
    await fs.copyFile(artifactPath,outputPath); await fs.chmod(outputPath,0o600);
    progress(100,`${extension.toUpperCase()} copied out of the temporary build workspace`);
    return {artifactPath:outputPath,artifactName:path.basename(outputPath),bytes:apkStat.size,mode,artifactType:mode==='aab'?'aab':'apk',source:repoUrl,...autofix};
  });
}

async function buildWebViewApp({ url, appName, packageName, mode = 'release', iconPath = null, onLine = () => {}, progress = () => {}, userId = 'system', jobId = null, signal }) {
  const safeUrl=validateEndpoint(url); const safeName=validateAppName(appName); const safePackage=validatePackageName(packageName);
  if (!['debug','release','aab'].includes(mode)) throw new Error('Build mode must be debug, release or aab');
  return withWorkspace('web2apk', async workspace => {
    const appDir=path.join(workspace,'webview_app'); progress(5,'Creating Flutter WebView project');
    await runWithRetry(config.flutterBin,['create','--platforms=android','--org',safePackage.split('.').slice(0,-1).join('.'),'--project-name',safePackage.split('.').at(-1),appDir],{cwd:workspace,timeoutMs:config.buildTimeoutMs,onLine,retries:0,signal});
    const mainDart=`import 'package:flutter/material.dart';\nimport 'package:webview_flutter/webview_flutter.dart';\nvoid main() => runApp(const WebShell());\nclass WebShell extends StatefulWidget { const WebShell({super.key}); @override State<WebShell> createState()=>_WebShellState(); }\nclass _WebShellState extends State<WebShell> { late final WebViewController controller; @override void initState(){ super.initState(); controller=WebViewController()..setJavaScriptMode(JavaScriptMode.unrestricted)..loadRequest(Uri.parse(${JSON.stringify(safeUrl)})); } @override Widget build(BuildContext context)=>MaterialApp(debugShowCheckedModeBanner:false,title:${JSON.stringify(safeName)},home:Scaffold(body:SafeArea(child:WebViewWidget(controller:controller)))); }\n`;
    await fs.writeFile(path.join(appDir,'lib','main.dart'),mainDart,{mode:0o600});
    const pubspec=path.join(appDir,'pubspec.yaml'); let content=await fs.readFile(pubspec,'utf8');
    content=content.replace(/^name:\s*.*$/m,`name: ${safePackage.split('.').at(-1)}`);
    if (!/^  webview_flutter:/m.test(content)) content=content.replace(/dependencies:\s*\n/,`dependencies:\n  webview_flutter: ^4.13.0\n`);
    await fs.writeFile(pubspec,content);
    const gradleGroovy=path.join(appDir,'android','app','build.gradle');
    const gradleKotlin=path.join(appDir,'android','app','build.gradle.kts');
    const gradle=await fs.stat(gradleGroovy).catch(()=>null)?gradleGroovy:gradleKotlin;
    let gradleFile=await fs.readFile(gradle,'utf8');
    if(gradle.endsWith('.kts')) gradleFile=gradleFile.replace(/applicationId\s*=\s*"[^"]+"/,`applicationId = "${safePackage}"`);
    else gradleFile=gradleFile.replace(/applicationId\s+['"][^'"]+['"]/,`applicationId "${safePackage}"`);
    await fs.writeFile(gradle,gradleFile);
    const signing = await configureReleaseSigning(appDir);
    if(['release','aab'].includes(mode)&&!signing.enabled) onLine('Release signing keystore not configured; Flutter default signing behavior will apply.','stderr');
    if(iconPath) {
      const { absolute: safeIconPath, info: iconInfo } = await resolveUploadPath(iconPath, 'Web2APK icon');
      if (iconInfo.size > 20 * 1024 * 1024) throw new Error('Web2APK icon exceeds 20 MB');
      const icon=await fs.readFile(safeIconPath); validateIconBuffer(icon); const sharp=require('sharp');
      for(const [folder,size] of [['mipmap-mdpi',48],['mipmap-hdpi',72],['mipmap-xhdpi',96],['mipmap-xxhdpi',144],['mipmap-xxxhdpi',192]]) {
        const target=path.join(appDir,'android','app','src','main','res',folder,'ic_launcher.png'); await fs.mkdir(path.dirname(target),{recursive:true}); await fs.writeFile(target,await sharp(icon).resize(size,size,{fit:'cover'}).png().toBuffer());
      }
    }
    const autofix = await runFlutterBuild(appDir, mode, { onLine, progress, userId, jobId, signal });
    const artifact = mode === 'aab' ? path.join(appDir,'build','app','outputs','bundle','release','app-release.aab') : path.join(appDir,'build','app','outputs','flutter-apk',mode==='release'?'app-release.apk':'app-debug.apk');
    const info = await validateAndroidArtifact(artifact);
    const artifactDir=config.artifactDir; await fs.mkdir(artifactDir,{recursive:true,mode:0o700}); const extension=mode==='aab'?'aab':'apk'; const outputPath=path.join(artifactDir,`${crypto.randomUUID()}-web2apk.${extension}`);
    await fs.copyFile(artifact,outputPath); await fs.chmod(outputPath,0o600); progress(100,'Web2APK artifact ready');
    return {artifactPath:outputPath,artifactName:path.basename(outputPath),bytes:info.size,artifactType:extension,mode,url:safeUrl,appName:safeName,packageName:safePackage,...autofix};
  });
}

async function buildUploadedZip({ zipPath, mode = 'release', onLine = () => {}, progress = () => {}, userId = 'system', jobId = null, signal }) {
  if (!path.isAbsolute(zipPath)) throw new Error('Uploaded project ZIP path must be absolute');
  if (!['debug','release','aab'].includes(mode)) throw new Error('Build mode must be debug, release or aab');
  const { absolute: safeZipPath, info: zipStat } = await resolveUploadPath(zipPath, 'Project ZIP');
  if (zipStat.size > 100 * 1024 * 1024) throw new Error('Project ZIP exceeds the 100 MB upload limit');
  return withWorkspace('flutter-upload', async workspace => {
    const AdmZip = require('adm-zip');
    const archive = new AdmZip(safeZipPath);
    const entries = archive.getEntries();
    validateZipEntries(entries);
    const extractRoot = path.join(workspace, 'extract');
    await fs.mkdir(extractRoot, { recursive: true, mode: 0o700 });
    archive.extractAllTo(extractRoot, true);
    const candidates = [extractRoot, ...((await fs.readdir(extractRoot, { withFileTypes: true })).filter(entry => entry.isDirectory()).map(entry => path.join(extractRoot, entry.name)))];
    let projectDir = null;
    for (const candidate of candidates) if (await fs.stat(path.join(candidate, 'pubspec.yaml')).catch(() => null)) { projectDir = candidate; break; }
    if (!projectDir) throw new Error('Could not find pubspec.yaml in ZIP root or its first-level directories');
    await fs.rm(path.join(projectDir, '.git'), { recursive: true, force: true });
    const signing = { enabled: false };
    if (['release','aab'].includes(mode)) onLine('Operator release signing is disabled for user-uploaded ZIPs; this output must not be treated as a signed production release.', 'stderr');
    progress(20, 'Flutter project extracted and ZIP paths validated');
    const autofix = await runFlutterBuild(projectDir, mode, { onLine, progress, userId, jobId, signal });
    const sourceApk = mode === 'aab' ? path.join(projectDir,'build','app','outputs','bundle','release','app-release.aab') : path.join(projectDir, 'build', 'app', 'outputs', 'flutter-apk', mode === 'release' ? 'app-release.apk' : 'app-debug.apk');
    const info = await validateAndroidArtifact(sourceApk);
    const artifactDir = config.artifactDir; await fs.mkdir(artifactDir, { recursive: true, mode: 0o700 });
    const extension = mode === 'aab' ? 'aab' : 'apk';
    const outputPath = path.join(artifactDir, `${crypto.randomUUID()}-${mode}.${extension}`);
    await fs.copyFile(sourceApk, outputPath); await fs.chmod(outputPath, 0o600);
    progress(100, `${extension.toUpperCase()} copied out of temporary workspace`);
    return { artifactPath: outputPath, artifactName: path.basename(outputPath), bytes: info.size, mode, artifactType: extension, source: path.basename(zipPath), ...autofix };
  });
}

module.exports={buildRepository,buildUploadedZip,buildWebViewApp,configureReleaseSigning,runFlutterBuild,validateAndroidArtifact,tuneGradleForConstrainedHost,resolveUploadPath,normalizeGitHubRepository,isTrustedSigningRepository};
