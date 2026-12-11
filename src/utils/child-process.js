'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { config } = require('../config/env');

const ALLOWED_BINARIES = new Set(['git', 'flutter', 'dart', 'java', 'javac', 'unzip', 'zip', 'node', 'sdkmanager', 'gradle']);
const MAX_LINE_CHARS = 32 * 1024;
const SAFE_CHILD_ENV = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP', 'TZ', 'TERM', 'CI',
  'JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_NDK_HOME', 'ANDROID_NDK_ROOT', 'ANDROID_USER_HOME',
  'FLUTTER_ROOT', 'PUB_CACHE', 'PUB_HOSTED_URL', 'FLUTTER_STORAGE_BASE_URL', 'GRADLE_USER_HOME', 'XDG_CACHE_HOME'
]);

function buildChildEnvironment(base = process.env, overrides = {}) {
  const result = {};
  for (const key of SAFE_CHILD_ENV) {
    if (typeof base[key] === 'string' && base[key].length <= 4096) result[key] = base[key];
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      const value = overrides[key];
      if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) throw new TypeError(`Invalid child environment value: ${key}`);
      result[key] = value;
    }
  }
  return result;
}

function assertCommand(command) {
  const base = path.basename(String(command));
  if (!ALLOWED_BINARIES.has(base)) throw new Error(`Executable is not allow-listed: ${base}`);
}

function runCommand(command, args = [], options = {}) {
  assertCommand(command);
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
    throw new TypeError('Command arguments must be strings without NUL bytes');
  }
  const {
    cwd,
    timeoutMs = config.buildTimeoutMs,
    onLine = () => {},
    onSpawn = () => {},
    env = {},
    maxOutputBytes = 4 * 1024 * 1024,
    maxLogBytes = 1024 * 1024,
    signal
  } = options;

  return new Promise((resolve, reject) => {
    if (cwd && !path.isAbsolute(cwd)) return reject(new Error('Working directory must be an absolute path'));
    if (signal?.aborted) {
      const error = new Error('Command aborted before start');
      error.name = 'AbortError';
      return reject(error);
    }
    const safeTimeout = Math.max(100, Math.min(Number(timeoutMs) || config.buildTimeoutMs, 2 * 60 * 60 * 1000));
    const outputLimit = Math.max(1024, Math.min(Number(maxOutputBytes) || 4 * 1024 * 1024, 16 * 1024 * 1024));
    const child = spawn(command, args, {
      cwd,
      env: buildChildEnvironment(process.env, env),
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try { onSpawn({ pid: child.pid, command: path.basename(command) }); } catch {}

    let output = '';
    let outputBytes = 0;
    let loggedBytes = 0;
    let logTruncationNotified = false;
    const logLimit = Math.max(1024, Math.min(Number(maxLogBytes) || 1024 * 1024, 4 * 1024 * 1024));
    const emitLogLine = (line, stream) => {
      if (loggedBytes >= logLimit) {
        if (!logTruncationNotified) { logTruncationNotified = true; try { onLine('[child output truncated by SC Build Pro log limit]', stream); } catch {} }
        return;
      }
      const text = String(line).slice(0, MAX_LINE_CHARS);
      const bytes = Buffer.byteLength(text, 'utf8');
      const remaining = logLimit - loggedBytes;
      const clipped = bytes > remaining ? Buffer.from(text).subarray(0, remaining).toString('utf8') : text;
      loggedBytes += Buffer.byteLength(clipped, 'utf8');
      try { onLine(clipped, stream); } catch {}
      if (bytes > remaining && !logTruncationNotified) { logTruncationNotified = true; try { onLine('[child output truncated by SC Build Pro log limit]', stream); } catch {} }
    };
    let stdoutPending = '';
    let stderrPending = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let forceTimer;
    let timer;

    const emitLines = (chunk, stream) => {
      let pending = stream === 'stdout' ? stdoutPending : stderrPending;
      pending += chunk.toString('utf8');
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      if (pending.length > MAX_LINE_CHARS) {
        emitLogLine(`${pending.slice(0, MAX_LINE_CHARS)} [line truncated]`, stream)
        pending = '';
      }
      for (const line of lines) {
        emitLogLine(line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)} [line truncated]` : line, stream)
      }
      if (stream === 'stdout') stdoutPending = pending;
      else stderrPending = pending;
    };

    const signalProcessTree = signalName => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signalName);
        else child.kill(signalName);
      } catch { try { child.kill(signalName); } catch {} }
    };
    const requestStop = reason => {
      if (settled) return;
      if (reason === 'timeout') timedOut = true;
      if (reason === 'abort') aborted = true;
      signalProcessTree('SIGTERM');
      forceTimer = setTimeout(() => {
        if (!settled) {
          signalProcessTree('SIGKILL');
        }
      }, 5000);
      forceTimer.unref?.();
    };

    const onAbort = () => requestStop('abort');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (stdoutPending) emitLogLine(stdoutPending, 'stdout');
      if (stderrPending) emitLogLine(stderrPending, 'stderr');
      if (timedOut) return reject(new Error(`Command timed out after ${safeTimeout}ms: ${path.basename(command)}`));
      if (aborted) {
        const abortError = new Error(`Command aborted: ${path.basename(command)}`);
        abortError.name = 'AbortError';
        return reject(abortError);
      }
      if (error) return reject(error);
      resolve(result);
    };

    timer = setTimeout(() => requestStop('timeout'), safeTimeout);
    timer.unref?.();
    child.stdout.on('data', chunk => {
      const text = chunk.toString('utf8');
      if (outputBytes < outputLimit) {
        const remaining = outputLimit - outputBytes;
        const slice = Buffer.from(text).subarray(0, remaining);
        output += slice.toString('utf8');
        outputBytes += slice.length;
      }
      emitLines(chunk, 'stdout');
    });
    child.stderr.on('data', chunk => {
      const text = chunk.toString('utf8');
      if (outputBytes < outputLimit) {
        const remaining = outputLimit - outputBytes;
        const slice = Buffer.from(text).subarray(0, remaining);
        output += slice.toString('utf8');
        outputBytes += slice.length;
      }
      emitLines(chunk, 'stderr');
    });
    child.on('error', error => finish(error));
    child.on('close', (code, signalName) => {
      if (timedOut || aborted) return finish(null);
      if (code === 0) return finish(null, { code, signal: signalName, output });
      finish(new Error(`${path.basename(command)} exited with code ${code ?? 'null'}${signalName ? ` (${signalName})` : ''}: ${output.slice(-12000)}`));
    });
  });
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error('Retry delay aborted');
      error.name = 'AbortError';
      reject(error);
      return;
    }
    let timer;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      const error = new Error('Retry delay aborted');
      error.name = 'AbortError';
      reject(error);
    };
    timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runWithRetry(command, args, options = {}) {
  const retries = Math.max(0, Math.min(5, options.retries || 0));
  const baseDelay = Math.max(100, options.retryBaseMs || 1000);
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await runCommand(command, args, options);
    } catch (error) {
      lastError = error;
      if (error.name === 'AbortError' || options.signal?.aborted || attempt === retries) break;
      await abortableDelay(Math.min(30000, baseDelay * (2 ** attempt)), options.signal);
    }
  }
  throw lastError;
}

async function withWorkspace(prefix, task) {
  await fs.mkdir(config.buildWorkspace, { recursive: true, mode: 0o700 });
  const workspace = await fs.mkdtemp(path.join(config.buildWorkspace, `${prefix}-`));
  await fs.chmod(workspace, 0o700);
  try { return await task(workspace); }
  finally {
    if (config.autoCleanupWorkspace) {
      await fs.rm(workspace, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
    }
  }
}

module.exports = { runCommand, runWithRetry, withWorkspace, assertCommand, ALLOWED_BINARIES, buildChildEnvironment, SAFE_CHILD_ENV };
