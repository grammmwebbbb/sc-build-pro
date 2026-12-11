PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS telegram_users (
  user_id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'Free' CHECK(role IN ('Owner','Admin','Reseller','Premium','Free')),
  credits INTEGER NOT NULL DEFAULT 10 CHECK(credits >= 0), joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_active TEXT, is_blocked INTEGER NOT NULL DEFAULT 0 CHECK(is_blocked IN (0,1)), metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_telegram_users_username ON telegram_users(username COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_telegram_users_role ON telegram_users(role);
CREATE TABLE IF NOT EXISTS panel_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, telegram_id TEXT UNIQUE, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'Free' CHECK(role IN ('Owner','Admin','Reseller','Premium','Free')),
  is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', price INTEGER NOT NULL DEFAULT 0 CHECK(price >= 0),
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS premium_users (
  user_id TEXT PRIMARY KEY, expires_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, source TEXT NOT NULL DEFAULT 'legacy'
);
CREATE TABLE IF NOT EXISTS redeem_codes (
  code TEXT PRIMARY KEY COLLATE NOCASE, credits INTEGER NOT NULL CHECK(credits > 0), max_uses INTEGER NOT NULL CHECK(max_uses > 0),
  used_count INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, expires_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS redeem_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL REFERENCES redeem_codes(code) ON DELETE CASCADE,
  user_id TEXT NOT NULL, redeemed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(code,user_id)
);
CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'Premium', issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  features_json TEXT NOT NULL DEFAULT '[]', signature TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired','revoked')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_licenses_user ON licenses(user_id);
CREATE TABLE IF NOT EXISTS build_jobs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, chat_id TEXT, kind TEXT NOT NULL, payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled')),
  progress INTEGER NOT NULL DEFAULT 0, position_hint INTEGER NOT NULL DEFAULT 0, attempt INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2, result_json TEXT, error_text TEXT, workspace TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK(cancel_requested IN (0,1)), worker_pid INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, started_at TEXT, finished_at TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_build_jobs_queue ON build_jobs(status,created_at);
CREATE INDEX IF NOT EXISTS idx_build_jobs_user ON build_jobs(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS job_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES build_jobs(id) ON DELETE CASCADE,
  level TEXT NOT NULL DEFAULT 'info', message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_job_logs_job ON job_logs(job_id,id);
CREATE TABLE IF NOT EXISTS user_states (
  user_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS app_stats (
  key TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT, detail_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ai_fix_runs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, job_id TEXT, provider TEXT, status TEXT NOT NULL,
  summary TEXT, details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS web_sessions (
  sid TEXT PRIMARY KEY, session_json TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON web_sessions(expires_at);
CREATE TABLE IF NOT EXISTS migration_log (
  source TEXT PRIMARY KEY, digest TEXT NOT NULL, imported_rows INTEGER NOT NULL, migrated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS product_orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, product_id INTEGER NOT NULL REFERENCES products(id),
  amount INTEGER NOT NULL, payment_method TEXT, payment_reference TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','cancelled')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS user_reports (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('feedback','bug')),
  message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','accepted','rejected','closed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS worker_locks (name TEXT PRIMARY KEY, pid INTEGER NOT NULL, process_start_token TEXT NOT NULL, acquired_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
