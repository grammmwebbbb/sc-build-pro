'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { config } = require('../config/env');
const { GitHubClient } = require('./github/client');
const { buildRepository, buildUploadedZip, buildWebViewApp, validateAndroidArtifact } = require('./flutter/local-builder');
const { runCommand } = require('../utils/child-process');
const logger = require('../utils/logger');

function createBuildWorker({ bot = null, getBot = null } = {}) {
  return async ({ job, payload, log, progress, signal }) => {
    const telegramBot = typeof getBot === 'function' ? getBot() : bot;
    const onLine = (line, stream) => {
      if (line.trim()) log(stream === 'stderr' ? 'warn' : 'info', line.slice(0, 3500));
    };
    let result;
    try {
      if (job.kind === 'flutter_build') {
        // A submitted repository URL is the source of truth: build that repository locally.
        // GitHub Actions uses a separate explicit job kind so configured runner settings never
        // silently override the repository selected by the user.
        result = await buildRepository({
          repoUrl: payload.repoUrl,
          branch: payload.branch || 'main',
          mode: payload.mode || 'release',
          onLine,
          progress,
          userId: job.user_id,
          jobId: job.id,
          signal
        });
      } else if (job.kind === 'github_actions_build') {
        const client = new GitHubClient();
        const flavor = payload.flavor === 'genetik' ? 'genetik' : 'normal';
        const ready = flavor === 'genetik'
          ? Boolean(config.githubGenetikToken && config.githubGenetikOwner && config.githubGenetikRepo)
          : client.ready();
        if (!ready) throw new Error(flavor === 'genetik'
          ? 'Genetik GitHub Actions is not configured; set GITHUB_GENETIK_TOKEN, GITHUB_GENETIK_OWNER and GITHUB_GENETIK_REPO'
          : 'GitHub Actions is not configured; set GITHUB_TOKEN, GITHUB_OWNER and GITHUB_REPO');
        const branch = payload.branch || (flavor === 'genetik' ? config.githubGenetikBranch : config.githubBranch);
        result = await client.build({
          mode: payload.mode || 'release', flavor, appName: payload.appName || '',
          packageName: payload.packageName || '', repoBranch: branch, signal,
          onProgress: run => progress(run.status === 'completed' ? 82 : run.status === 'in_progress' ? 60 : 40, `GitHub Actions run ${run.id}: ${run.status}`)
        });
        progress(92, 'GitHub Actions artifact downloaded and ZIP integrity verified');
      } else if (job.kind === 'flutter_zip_build') {
        result = await buildUploadedZip({
          zipPath: payload.zipPath,
          mode: payload.mode || 'release',
          onLine,
          progress,
          userId: job.user_id,
          jobId: job.id,
          signal
        });
      } else if (job.kind === 'web2apk') {
        const client = new GitHubClient({ workflow: config.githubWeb2apkWorkflowFile });
        if (client.ready()) {
          const dispatched = await client.dispatchWorkflow({
            url: payload.url,
            app_name: payload.appName,
            package_name: payload.packageName,
            build_type: payload.mode || 'release',
            mode: payload.mode || 'release'
          }, { workflow: config.githubWeb2apkWorkflowFile, branch: config.githubBranch, signal });
          const run = await client.waitForRun({
            ...dispatched,
            signal,
            onProgress: item => progress(item.status === 'completed' ? 82 : item.status === 'in_progress' ? 60 : 40, `GitHub Web2APK run ${item.id}: ${item.status}`)
          });
          const artifacts = await client.listArtifacts(run.id);
          const artifact = artifacts.find(item => !item.expired);
          if (!artifact) throw new Error('Web2APK workflow succeeded but no artifact was published');
          const artifactName = String(artifact.name || '').toLowerCase();
          const extension = artifactName.endsWith('.apk') ? 'apk' : artifactName.endsWith('.aab') ? 'aab' : 'zip';
          const artifactPath = path.join(config.artifactDir, `${run.id}-web2apk.${extension}`);
          await client.downloadArtifact(artifact, artifactPath, { signal });
          if (extension === 'zip') await runCommand('unzip', ['-tqq', artifactPath], { cwd: path.dirname(artifactPath), timeoutMs: 120000, signal });
          else await validateAndroidArtifact(artifactPath);
          result = { runId: run.id, htmlUrl: run.html_url, artifactPath, artifactName: path.basename(artifactPath), artifactType: extension, bytes: (await fs.stat(artifactPath)).size, mode: payload.mode || 'release' };
        } else {
          result = await buildWebViewApp({
            url: payload.url,
            appName: payload.appName,
            packageName: payload.packageName,
            mode: payload.mode || 'release',
            onLine,
            progress,
            iconPath: payload.iconPath || null,
            userId: job.user_id,
            jobId: job.id,
            signal
          });
        }
      } else {
        throw new Error(`Unsupported build job kind: ${job.kind}`);
      }

      if (!result?.artifactPath) throw new Error('Build worker returned without an artifact path');
      const artifactStat = await fs.stat(result.artifactPath).catch(() => null);
      if (!artifactStat?.isFile() || artifactStat.size < 1024) throw new Error('Build worker artifact is missing or invalid; refusing to mark the job successful');
      result.bytes = artifactStat.size;
      result.artifactName ||= path.basename(result.artifactPath);

      if (telegramBot && job.chat_id) {
        try {
          await telegramBot.sendDocument(job.chat_id, result.artifactPath, {
            caption: `✅ Build selesai\nJob: ${job.id}\nMode: ${payload.mode || 'release'}`,
            disable_content_type_detection: false
          });
        } catch (error) {
          log('error', `Artifact ready but Telegram delivery failed: ${logger.redact(error.message)}`);
        }
      }
      if (payload.zipPath) await fs.rm(payload.zipPath, { force: true }).catch(() => {});
      if (payload.iconPath) await fs.rm(payload.iconPath, { force: true }).catch(() => {});
      return result;
    } catch (error) {
      if (job.attempt >= job.max_attempts || error.name === 'AbortError') {
        if (payload.zipPath) await fs.rm(payload.zipPath, { force: true }).catch(() => {});
        if (payload.iconPath) await fs.rm(payload.iconPath, { force: true }).catch(() => {});
      }
      logger.error(`Build job ${job.id} failed`, error);
      throw error;
    }
  };
}

module.exports = { createBuildWorker };
