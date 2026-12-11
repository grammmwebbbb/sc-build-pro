'use strict';
const { migrateLegacy } = require('../src/database/migrate');
const { config } = require('../src/config/env');
const argIndex = process.argv.indexOf('--from');
const from = argIndex >= 0 ? process.argv[argIndex + 1] : config.legacyDataDir;
try { process.stdout.write(`${JSON.stringify(migrateLegacy({ from }), null, 2)}\n`); }
catch (error) { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; }
