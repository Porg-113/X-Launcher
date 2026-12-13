'use strict';
const fs = require('node:fs');

function confirmVisibleStartup(window, version, environment = process.env) {
  const file = environment.X_LAUNCHER_HEALTH_FILE;
  const token = environment.X_LAUNCHER_HEALTH_TOKEN;
  if (!file || !token || window.isDestroyed() || !window.isVisible()) return false;
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify({ token, version, pid: process.pid }), { flag: 'wx' });
    fs.renameSync(temporary, file);
    delete environment.X_LAUNCHER_HEALTH_FILE;
    delete environment.X_LAUNCHER_HEALTH_TOKEN;
    return true;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
module.exports = { confirmVisibleStartup };
