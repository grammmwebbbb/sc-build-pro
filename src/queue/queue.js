'use strict';

const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { openDatabase } = require('../database/connection');
const { initializeDatabase } = require('../database');
const { config } = require('../config/env');
const logger = require('../utils/logger');

function processStartToken(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    const fields = stat.slice(end + 2).trim().split(/\s+/);
    return fields[19] || 'unknown'; // /proc stat field 22: starttime
  } catch {
    try { process.kill(pid, 0); return 'alive-unknown'; } catch { return null; }
  }
}

function isSameProcess(pid, token) {
  const current = processStartToken(pid);
  return Boolean(current && (token === 'alive-unknown' || current === token));
}

class PersistentQueue extends EventEmitter {
  constructor({
    db = openDatabase(),
    concurrency = config.queueConcurrency,
    maxPending = config.queueMaxPending,
    maxPerUser = config.queueMaxPerUser,
    worker,
    maxAttempts = config.queueMaxAttempts,
    retryBaseMs = config.buildRetryBaseMs
  } = {}) {
    super();
    if (typeof worker !== 'function') throw new TypeError('PersistentQueue requires a worker function');
    this.db = initializeDatabase(db);
    this.concurrency = Math.max(1, Math.min(8, Number(concurrency) || 1));
    this.maxPending = Math.max(1, Number(maxPending) || 100);
    this.maxPerUser = Math.max(1, Number(maxPerUser) || 5);
    this.worker = worker;
    this.maxAttempts = Math.max(1, Number(maxAttempts) || 2);
    this.retryBaseMs = Math.max(100, Number(retryBaseMs) || 1500);
    this.active = 0;
    this.started = false;
    this.stopped = false;
    this.pumpScheduled = false;
    this.timers = new Set();
    this.controllers = new Map();
    this.lockAcquired = false;
    this.workerName = 'build-worker';
    this.pollTimer = null;
  }

  acquireWorkerLock() {
    const existing = this.db.prepare('SELECT pid,process_start_token FROM worker_locks WHERE name=?').get(this.workerName);
    if (existing && isSameProcess(Number(existing.pid), existing.process_start_token)) {
      throw new Error(`Build worker is already running (PID ${existing.pid}); refusing a second worker instance`);
    }
    this.db.prepare('DELETE FROM worker_locks WHERE name=?').run(this.workerName);
    const token = processStartToken(process.pid) || 'alive-unknown';
    this.db.prepare('INSERT INTO worker_locks(name,pid,process_start_token) VALUES(?,?,?)').run(this.workerName, process.pid, token);
    this.lockAcquired = true;
  }

  releaseWorkerLock() {
    if (!this.lockAcquired) return;
    this.db.prepare('DELETE FROM worker_locks WHERE name=? AND pid=?').run(this.workerName, process.pid);
    this.lockAcquired = false;
  }

  start() {
    if (this.started) return;
    this.acquireWorkerLock();
    const dangling = this.db.prepare("SELECT id,attempt,max_attempts,worker_pid FROM build_jobs WHERE status='running'").all();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const job of dangling) {
        const message = `WORKER_INTERRUPTED: worker process stopped while this job was active (previous PID ${job.worker_pid || 'unknown'}). The job was NOT requeued automatically to avoid duplicate Gradle builds. Inspect running Flutter/Gradle processes and disk usage, then use the explicit Retry action.`;
        this.db.prepare("UPDATE build_jobs SET status='failed',error_text=?,finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP,worker_pid=NULL WHERE id=? AND status='running'").run(message, job.id);
        this.writeLog(job.id, 'error', message);
        this.db.prepare("INSERT INTO app_stats(key,value) VALUES('build_failed',1) ON CONFLICT(key) DO UPDATE SET value=value+1,updated_at=CURRENT_TIMESTAMP").run();
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      this.releaseWorkerLock();
      throw error;
    }
    this.started = true;
    this.stopped = false;
    this.emit('recovered', dangling.length);
    // The web process writes queue rows through a different connection/process. Polling is
    // required so an already-idle worker notices jobs enqueued after its initial startup.
    this.pollTimer = setInterval(() => this.schedulePump(), 1000);
    this.pollTimer.unref?.();
    this.schedulePump();
  }

  async stop({ timeoutMs = config.buildTimeoutMs + 60000 } = {}) {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    if (this.active === 0) {
      this.releaseWorkerLock();
      return true;
    }
    return new Promise(resolve => {
      let settled = false;
      const finish = completed => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.removeListener('idle-check', checkIdle);
        if (completed) this.releaseWorkerLock();
        resolve(completed);
      };
      const checkIdle = () => { if (this.active === 0) finish(true); };
      const timeout = setTimeout(() => finish(false), Math.max(1000, timeoutMs));
      timeout.unref?.();
      this.on('idle-check', checkIdle);
      checkIdle();
    });
  }

  enqueue({ userId, chatId = null, kind, payload = {}, maxAttempts = this.maxAttempts }) {
    if (!userId || typeof kind !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(kind)) throw new Error('Invalid build job identity or kind');
    const payloadJson = JSON.stringify(payload);
    if (Buffer.byteLength(payloadJson) > 256 * 1024) throw new Error('Build job payload exceeds 256 KB');
    const active = this.db.prepare("SELECT COUNT(*) AS n FROM build_jobs WHERE status IN ('queued','running')").get().n;
    if (active >= this.maxPending) throw new Error(`Build queue is full (${this.maxPending} active jobs maximum)`);
    const userActive = this.db.prepare("SELECT COUNT(*) AS n FROM build_jobs WHERE user_id=? AND status IN ('queued','running')").get(String(userId)).n;
    if (userActive >= this.maxPerUser) throw new Error(`You already have ${this.maxPerUser} active build jobs`);
    const id = crypto.randomUUID();
    this.db.prepare(`INSERT INTO build_jobs(id,user_id,chat_id,kind,payload_json,status,max_attempts)
      VALUES(?,?,?,?,?,'queued',?)`).run(id, String(userId), chatId === null ? null : String(chatId), kind, payloadJson, maxAttempts);
    const position = this.position(id);
    const job = this.get(id);
    this.writeLog(id, 'info', `Job queued at position ${position}.`);
    this.emit('queued', { job: this.presentJob(job), position, ahead: active });
    this.schedulePump();
    return { job, position, estimatedSeconds: Math.max(30, position * 180) };
  }

  get(id) { return this.db.prepare('SELECT * FROM build_jobs WHERE id=?').get(id) || null; }

  presentJob(job) {
    if (!job) return null;
    const { payload_json, ...safe } = job;
    let result = null;
    try { result = job.result_json ? JSON.parse(job.result_json) : null; } catch {}
    safe.result = result ? { artifactName: result.artifactName || null, bytes: result.bytes || null, mode: result.mode || null, runId: result.runId || null, autofix: Boolean(result.autofix), artifactAvailable: Boolean(result.artifactPath) } : null;
    delete safe.result_json;
    return safe;
  }

  list({ userId = null, limit = 50 } = {}) {
    const rows = userId
      ? this.db.prepare('SELECT * FROM build_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(String(userId), limit)
      : this.db.prepare('SELECT * FROM build_jobs ORDER BY created_at DESC LIMIT ?').all(limit);
    return rows.map(row => this.presentJob(row));
  }

  position(id) {
    const job = this.get(id);
    if (!job || job.status !== 'queued') return 0;
    return this.db.prepare("SELECT COUNT(*) AS n FROM build_jobs WHERE status='queued' AND (created_at < ? OR (created_at=? AND id<=?))").get(job.created_at, job.created_at, id).n;
  }

  stats() {
    const rows = this.db.prepare('SELECT status,COUNT(*) AS count FROM build_jobs GROUP BY status').all();
    const result = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0, concurrency: this.concurrency, activeInProcess: this.active };
    for (const row of rows) result[row.status] = row.count;
    return result;
  }

  getLogs(id, afterId = 0, limit = 500) {
    return this.db.prepare('SELECT id,level,message,created_at FROM job_logs WHERE job_id=? AND id>? ORDER BY id LIMIT ?').all(id, afterId, limit);
  }

  getLatestLogs(afterId = 0, limit = 200, userId = null) {
    if (userId === null || userId === undefined) {
      return this.db.prepare(`SELECT l.id,l.job_id AS jobId,j.user_id AS userId,l.level,l.message,l.created_at AS createdAt
        FROM job_logs l JOIN build_jobs j ON j.id=l.job_id WHERE l.id>? ORDER BY l.id LIMIT ?`).all(afterId, limit);
    }
    return this.db.prepare(`SELECT l.id,l.job_id AS jobId,j.user_id AS userId,l.level,l.message,l.created_at AS createdAt
      FROM job_logs l JOIN build_jobs j ON j.id=l.job_id WHERE l.id>? AND j.user_id=? ORDER BY l.id LIMIT ?`).all(afterId, String(userId), limit);
  }

  writeLog(jobId, level, message) {
    const clean = logger.redact(String(message || '')).slice(0, 8000);
    const result = this.db.prepare('INSERT INTO job_logs(job_id,level,message) VALUES(?,?,?)').run(jobId, level, clean);
    if (Number(result.lastInsertRowid) % 128 === 0) {
      this.db.prepare('DELETE FROM job_logs WHERE job_id=? AND id IN (SELECT id FROM job_logs WHERE job_id=? ORDER BY id DESC LIMIT -1 OFFSET 2000)').run(jobId, jobId);
    }
    this.emit('log', { jobId, id: Number(result.lastInsertRowid), level, message: clean, createdAt: new Date().toISOString() });
  }

  setProgress(id, progress, message) {
    const value = Math.max(0, Math.min(99, Math.floor(Number(progress) || 0)));
    const changed = this.db.prepare("UPDATE build_jobs SET progress=MAX(progress,?),updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running' AND cancel_requested=0").run(value, id);
    if (changed.changes && message) this.writeLog(id, 'info', message);
    if (changed.changes) this.emit('progress', { id, progress: value });
  }

  cancel(id, userId, isAdmin = false) {
    const job = this.get(id);
    if (!job || (!isAdmin && job.user_id !== String(userId))) return false;
    if (job.status === 'queued') {
      const result = this.db.prepare("UPDATE build_jobs SET status='cancelled',finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run(id);
      if (result.changes) { this.writeLog(id, 'warn', 'Job cancelled before execution.'); this.emit('cancelled', { id }); }
      return result.changes > 0;
    }
    if (job.status === 'running') {
      const result = this.db.prepare("UPDATE build_jobs SET cancel_requested=1,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'").run(id);
      const controller = this.controllers.get(id);
      if (controller) controller.abort();
      if (result.changes) this.writeLog(id, 'warn', 'Cancellation requested; the active build process is being stopped gracefully.');
      return result.changes > 0;
    }
    return false;
  }

  retry(id, userId, isAdmin = false) {
    const job = this.get(id);
    if (!job || (!isAdmin && job.user_id !== String(userId))) return false;
    if (job.status !== 'failed') return false;
    if (String(job.error_text || '').startsWith('WORKER_INTERRUPTED:') && !isAdmin) return false;
    const result = this.db.prepare("UPDATE build_jobs SET status='queued',progress=0,attempt=0,result_json=NULL,error_text=NULL,cancel_requested=0,worker_pid=NULL,started_at=NULL,finished_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='failed'").run(id);
    if (result.changes) {
      this.writeLog(id, 'warn', 'Job was explicitly retried by an authorized user. Verify no orphan Flutter/Gradle process is still running before retrying interrupted jobs.');
      this.emit('queued', { job: this.presentJob(this.get(id)), position: this.position(id), ahead: 0 });
      this.schedulePump();
    }
    return result.changes > 0;
  }

  schedulePump() {
    if (!this.started || this.stopped || this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => { this.pumpScheduled = false; this.pump(); });
  }

  pump() {
    while (!this.stopped && this.active < this.concurrency) {
      const job = this.db.prepare("SELECT * FROM build_jobs WHERE status='queued' ORDER BY created_at,id LIMIT 1").get();
      if (!job) return;
      const claimed = this.db.prepare("UPDATE build_jobs SET status='running',attempt=attempt+1,worker_pid=?,cancel_requested=0,started_at=COALESCE(started_at,CURRENT_TIMESTAMP),updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='queued'").run(process.pid, job.id);
      if (!claimed.changes) continue;
      const running = this.get(job.id);
      this.active++;
      this.runJob(running).catch(error => logger.error('Queue worker escaped error', error)).finally(() => {
        this.active = Math.max(0, this.active - 1);
        this.emit('idle-check', this.stats());
        this.schedulePump();
      });
    }
  }

  async runJob(job) {
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    const log = (level, message) => this.writeLog(job.id, level, message);
    const progress = (value, message) => this.setProgress(job.id, value, message);
    try {
      log('info', `Worker started (attempt ${job.attempt}/${job.max_attempts}, PID ${process.pid}).`);
      const result = await this.worker({ job, payload: JSON.parse(job.payload_json), log, progress, signal: controller.signal });
      const current = this.get(job.id);
      if (current?.cancel_requested) {
        this.db.prepare("UPDATE build_jobs SET status='cancelled',worker_pid=NULL,finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'").run(job.id);
        log('warn', 'Job cancelled; any partial artifacts were not marked successful.');
        this.emit('cancelled', { id: job.id });
        return;
      }
      const saved = this.db.prepare("UPDATE build_jobs SET status='succeeded',progress=100,result_json=?,error_text=NULL,worker_pid=NULL,finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'").run(JSON.stringify(result || {}), job.id);
      if (!saved.changes) throw new Error('Job state changed before completion; refusing to overwrite the current state');
      this.db.prepare("INSERT INTO app_stats(key,value) VALUES('build_success',1) ON CONFLICT(key) DO UPDATE SET value=value+1,updated_at=CURRENT_TIMESTAMP").run();
      log('info', 'Job completed successfully.');
      this.emit('completed', { id: job.id, result: result || {} });
    } catch (error) {
      const current = this.get(job.id);
      const cancelled = Boolean(current?.cancel_requested) || error.name === 'AbortError';
      if (cancelled) {
        this.db.prepare("UPDATE build_jobs SET status='cancelled',worker_pid=NULL,error_text='Cancelled by user',finished_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'").run(job.id);
        log('warn', 'Build process stopped after cancellation request.');
        this.emit('cancelled', { id: job.id });
      } else {
        const retry = job.attempt < job.max_attempts && !this.stopped;
        const status = retry ? 'queued' : 'failed';
        const safeMessage = logger.redact(String(error.message || error)).slice(0, 4000);
        this.db.prepare("UPDATE build_jobs SET status=?,error_text=?,worker_pid=NULL,finished_at=CASE WHEN ?='failed' THEN CURRENT_TIMESTAMP ELSE NULL END,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='running'")
          .run(status, safeMessage, status, job.id);
        log('error', String(error.stack || error.message || error));
        if (!retry) {
          this.db.prepare("INSERT INTO app_stats(key,value) VALUES('build_failed',1) ON CONFLICT(key) DO UPDATE SET value=value+1,updated_at=CURRENT_TIMESTAMP").run();
          this.emit('failed', { id: job.id, error: safeMessage });
        } else {
          const delay = Math.min(60000, this.retryBaseMs * (2 ** Math.max(0, job.attempt - 1)));
          log('warn', `Retry scheduled in ${delay}ms.`);
          const timer = setTimeout(() => { this.timers.delete(timer); this.schedulePump(); }, delay);
          this.timers.add(timer);
        }
      }
    } finally {
      this.controllers.delete(job.id);
    }
  }
}

module.exports = { PersistentQueue, processStartToken, isSameProcess };
