'use strict';

const { config } = require('../../config/env');
const { runWithRetry } = require('../../utils/child-process');
const fs = require('node:fs/promises');
const path = require('node:path');

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { const error = new Error('GitHub operation aborted'); error.name = 'AbortError'; reject(error); return; }
    let timer;
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
    const abort = () => { cleanup(); const error = new Error('GitHub operation aborted'); error.name = 'AbortError'; reject(error); };
    timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
function validateSegment(value, label) {
  const text = String(value || '');
  if (!/^[A-Za-z0-9_.-]{1,120}$/.test(text) || text === '.' || text === '..') throw new Error(`Invalid GitHub ${label}`);
  return text;
}
function validateBranch(value) {
  const text = String(value || '');
  const parts = text.split('/');
  if (text.length > 200 || !parts.length || parts.some(part => !/^[A-Za-z0-9_.-]{1,100}$/.test(part) || part === '.' || part === '..') || text.includes('..') || text.includes('\\')) throw new Error('Invalid GitHub branch name');
  return text;
}
function validateWorkflow(value) {
  const text = String(value || '');
  if (!/^(?:[A-Za-z0-9_.-]{1,120}\.ya?ml|\.github\/workflows\/[A-Za-z0-9_.-]{1,120}\.ya?ml)$/.test(text)) throw new Error('Invalid GitHub workflow file path');
  return text;
}
function workflowPath(value) { return validateWorkflow(value).split('/').map(encodeURIComponent).join('/'); }

async function readResponseText(response, maxBytes = 2 * 1024 * 1024) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (declared > maxBytes) {
    await response.body?.cancel?.().catch?.(() => {});
    const error = new Error('GitHub API response exceeded the 2 MB response limit');
    error.code = 'GITHUB_RESPONSE_TOO_LARGE';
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
        const error = new Error('GitHub API response exceeded the 2 MB response limit');
        error.code = 'GITHUB_RESPONSE_TOO_LARGE';
        throw error;
      }
      chunks.push(Buffer.from(value));
    }
  } finally { try { reader.releaseLock(); } catch {} }
  return Buffer.concat(chunks,total).toString('utf8');
}

class GitHubClient {
  constructor(options = {}) {
    this.apiBase = options.apiBase || config.githubApiUrl;
    this.token = options.token || config.githubToken;
    this.owner = options.owner || config.githubOwner;
    this.repo = options.repo || config.githubRepo;
    this.workflow = options.workflow || config.githubWorkflowFile;
    this.branch = options.branch || config.githubBranch;
    this.pollIntervalMs = config.githubPollIntervalMs;
    this.maxWaitMs = config.githubBuildMaxWaitMs;
  }
  ready() { return Boolean(this.token && this.owner && this.repo); }
  async request(endpoint, { method = 'GET', body, timeoutMs = 30000, retries = 2, headers = {}, signal } = {}) {
    if (!this.ready()) throw new Error('GitHub integration is not configured; set GITHUB_TOKEN, GITHUB_OWNER and GITHUB_REPO');
    const base = new URL(this.apiBase);
    if (base.protocol !== 'https:' || !['api.github.com', 'github-api.internal'].includes(base.hostname)) throw new Error('GITHUB_API_URL must point to the trusted GitHub API host');
    const url = new URL(endpoint, `${this.apiBase.replace(/\/$/, '')}/`);
    let lastError;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const abortRequest = () => controller.abort();
      if (signal) { if (signal.aborted) controller.abort(); else signal.addEventListener('abort', abortRequest, { once: true }); }
      try {
        const response = await fetch(url, {
          method, signal: controller.signal,
          headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'SC-Build-Pro/7.0', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error'
        });
        if (response.status === 204) return { status: 204 };
        const text = await readResponseText(response);
        let data; try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text.slice(0, 500) }; }
        if (!response.ok) {
          const error = new Error(`GitHub API ${response.status}: ${data.message || response.statusText}`);
          error.status = response.status;
          if (![408, 429, 500, 502, 503, 504].includes(response.status) || attempt === retries) throw error;
          lastError = error;
        } else return data;
      } catch (error) {
        lastError = error;
        if (error.code === 'GITHUB_RESPONSE_TOO_LARGE') throw error;
        if (signal?.aborted) { const abortError = new Error('GitHub request aborted'); abortError.name = 'AbortError'; throw abortError; }
        if (error.status && ![408,429,500,502,503,504].includes(error.status)) throw error;
        if (attempt === retries) throw error;
      } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', abortRequest); }
      const retryDelay = Math.min(20000, 700 * (2 ** attempt)) + Math.floor(Math.random() * 250);
      if (signal?.aborted) { const abortError = new Error('GitHub request aborted'); abortError.name = 'AbortError'; throw abortError; }
      await sleep(retryDelay, signal);
    }
    throw lastError || new Error('GitHub API request failed');
  }
  repoPath() { return `/repos/${validateSegment(this.owner,'owner')}/${validateSegment(this.repo,'repository')}`; }
  async dispatchWorkflow(inputs = {}, options = {}) {
    const workflow = validateWorkflow(options.workflow || this.workflow);
    const branch = validateBranch(options.branch || this.branch);
    const beforeRuns = await this.request(`${this.repoPath()}/actions/workflows/${workflowPath(workflow)}/runs?per_page=100`, { signal: options.signal });
    const beforeRunId = Math.max(0, ...(beforeRuns.workflow_runs || []).map(run => Number(run.id) || 0));
    const dispatchedAt = new Date().toISOString();
    await this.request(`${this.repoPath()}/actions/workflows/${workflowPath(workflow)}/dispatches`, {
      method: 'POST', body: { ref: branch, inputs }, signal: options.signal
    });
    return { workflow, branch, dispatchedAt, beforeRunId };
  }
  async waitForRun({ workflow, branch, dispatchedAt, beforeRunId = 0, onProgress = () => {}, timeoutMs = this.maxWaitMs, signal } = {}) {
    const started = Date.now();
    let run = null;
    while (Date.now() - started < timeoutMs) {
      const result = await this.request(`${this.repoPath()}/actions/workflows/${workflowPath(workflow)}/runs?branch=${encodeURIComponent(branch)}&event=workflow_dispatch&per_page=100`, { signal });
      const candidates = (result.workflow_runs || []).filter(item => Number(item.id) > Number(beforeRunId) && item.created_at >= dispatchedAt && item.head_branch === branch);
      if (candidates.length > 1) throw new Error('Multiple GitHub workflow runs match this dispatch window. Refusing to attach another build job to an ambiguous run; serialize this workflow or use a dedicated workflow/repository.');
      run = candidates[0] || null;
      if (run && run.status === 'completed') {
        if (run.conclusion !== 'success') throw new Error(`GitHub workflow completed with conclusion: ${run.conclusion}`);
        return run;
      }
      if (run) onProgress(run);
      if (signal?.aborted) { const error = new Error('GitHub build polling aborted'); error.name = 'AbortError'; throw error; }
      await sleep(this.pollIntervalMs, signal);
    }
    throw new Error(`GitHub build wait timeout after ${timeoutMs}ms`);
  }
  async listArtifacts(runId) {
    const data = await this.request(`${this.repoPath()}/actions/runs/${Number(runId)}/artifacts?per_page=100`);
    return data.artifacts || [];
  }
  async downloadArtifact(artifact, outputPath, { signal, maxBytes = config.githubArtifactMaxBytes, timeoutMs = 10 * 60 * 1000 } = {}) {
    if (!artifact || !Number.isSafeInteger(Number(artifact.id)) || Number(artifact.id) <= 0) throw new Error('Invalid GitHub artifact');
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 * 1024 || maxBytes > 2 * 1024 * 1024 * 1024) throw new Error('Invalid GitHub artifact size limit');
    const url = new URL(`${this.apiBase.replace(/\/$/, '')}${this.repoPath()}/actions/artifacts/${Number(artifact.id)}/zip`);
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), Math.max(1000, timeoutMs));
    timer.unref?.();
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal;
    let temporary = null;
    let handle = null;
    try {
      const response = await fetch(url, {
        signal: combinedSignal,
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'SC-Build-Pro/7.0' },
        redirect: 'follow'
      });
      if (!response.ok || !response.body) throw new Error(`Artifact download failed: HTTP ${response.status}`);
      const declared = Number(response.headers.get('content-length') || 0);
      if (declared > maxBytes) {
        await response.body.cancel().catch(() => {});
        throw new Error('GitHub artifact exceeds the configured download limit');
      }
      await fs.mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
      temporary = `${outputPath}.${require('node:crypto').randomUUID()}.partial`;
      handle = await fs.open(temporary, 'wx', 0o600);
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > maxBytes) throw new Error('GitHub artifact exceeded the configured download limit');
        await handle.write(chunk);
      }
      if (!total) throw new Error('GitHub artifact download was empty');
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporary, outputPath);
      temporary = null;
      await fs.chmod(outputPath, 0o600);
      return outputPath;
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
      if (timeoutController.signal.aborted && !signal?.aborted) {
        const timeoutError = new Error(`GitHub artifact download timed out after ${Math.max(1000, timeoutMs)}ms`);
        timeoutError.code = 'GITHUB_ARTIFACT_TIMEOUT';
        throw timeoutError;
      }
      throw error;
    } finally { clearTimeout(timer); }
  }

  async build({ mode = 'release', flavor = 'normal', appName = '', packageName = '', repoBranch, onProgress = () => {}, signal } = {}) {
    if (!['debug', 'release', 'aab'].includes(mode)) throw new Error('Build mode must be debug, release or aab');
    const genetik = flavor === 'genetik';
    const client = genetik ? new GitHubClient({ token: config.githubGenetikToken, owner: config.githubGenetikOwner, repo: config.githubGenetikRepo, workflow: config.githubGenetikWorkflowFile, branch: config.githubGenetikBranch }) : this;
    const workflow = genetik ? config.githubGenetikWorkflowFile : this.workflow;
    const branch = repoBranch || (genetik ? config.githubGenetikBranch : this.branch);
    const inputs = { build_type: mode, mode, app_name: appName.slice(0, 40), package_name: packageName, flavor };
    const dispatched = await client.dispatchWorkflow(inputs, { workflow, branch, signal });
    const run = await client.waitForRun({ ...dispatched, onProgress, signal });
    const artifacts = await client.listArtifacts(run.id);
    const artifact = artifacts.find(item => !item.expired && /apk|build/i.test(item.name)) || artifacts.find(item => !item.expired);
    if (!artifact) throw new Error('Workflow succeeded but no unexpired build artifact was published');
    await fs.mkdir(config.artifactDir, { recursive: true, mode: 0o700 });
    const artifactPath = path.join(config.artifactDir, `${run.id}-${artifact.name.replace(/[^A-Za-z0-9_.-]/g,'_')}.zip`);
    await client.downloadArtifact(artifact, artifactPath, { signal });
    await require('../../utils/child-process').runCommand('unzip', ['-tqq', artifactPath], { cwd: path.dirname(artifactPath), timeoutMs: 120000, signal, maxOutputBytes: 64 * 1024 });
    return { runId: run.id, htmlUrl: run.html_url, artifactPath, artifactName: artifact.name, mode, flavor };
  }
}

async function gitCloneRepository(repoUrl, destination, branch = 'main', onLine = () => {}, signal) {
  const url = new URL(repoUrl);
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash) throw new Error('Only clean https://github.com/owner/repo[.git] repository URLs are accepted');
  if (!/^\/[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}(\.git)?$/.test(url.pathname)) throw new Error('Invalid GitHub repository path');
  validateBranch(branch);
  await runWithRetry('git', ['clone', '--depth', '1', '--branch', branch, '--', url.toString(), destination], { cwd: path.dirname(destination), retries: 2, onLine, signal });
}
module.exports = { GitHubClient, gitCloneRepository, validateSegment, validateBranch, validateWorkflow, readResponseText };
