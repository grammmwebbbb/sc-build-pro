'use strict';

module.exports = {
  apps: [
    {
      name: 'sc-build-pro-web',
      script: './index.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '850M',
      restart_delay: 3000,
      exp_backoff_restart_delay: 100,
      kill_timeout: 15000,
      env: { NODE_ENV: 'production' },
      time: true
    },
    {
      name: 'sc-build-pro-worker',
      script: './worker.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '850M',
      restart_delay: 3000,
      exp_backoff_restart_delay: 100,
      // Build execution is drained on SIGTERM; do not couple it to web restarts.
      kill_timeout: 7500000,
      env: { NODE_ENV: 'production' },
      time: true
    }
  ]
};
