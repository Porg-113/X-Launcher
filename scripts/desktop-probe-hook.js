'use strict';
const fs = require('node:fs');
const file = process.env.X_LAUNCHER_PROBE_LOG;
if (file) {
  fs.appendFileSync(file, JSON.stringify({ cwd: process.cwd(), argv: process.argv }) + '\n');
  process.on('uncaughtExceptionMonitor', error => fs.appendFileSync(file, error.stack + '\n'));
  process.on('exit', code => fs.appendFileSync(file, `exit ${code}\n`));
}
