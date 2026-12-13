'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { spawn } = require('child_process');

const preflightArgument = '--x-launcher-preflight-complete';
if (app.isPackaged && process.platform === 'win32' && process.env.ELECTRON_RUN_AS_NODE !== '1' && !process.argv.includes(preflightArgument)) {
  let bootstrapRoot = path.dirname(app.getPath('exe'));
  if (path.basename(path.dirname(bootstrapRoot)) === 'versions' && path.basename(path.dirname(path.dirname(bootstrapRoot))) === '.x-prelaunch') {
    bootstrapRoot = path.resolve(bootstrapRoot, '../../..');
  }
  const bootstrapPath = path.join(bootstrapRoot, 'X Launcher.exe');
  const bootstrap = spawn(bootstrapPath, process.argv.slice(1), {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  bootstrap.unref();
  process.exit(0);
}
process.argv = process.argv.filter((argument) => argument !== preflightArgument);

const sourceParts = ["part-01.jsfrag","part-02.jsfrag","part-03.jsfrag","part-04.jsfrag","part-05.jsfrag"];
const source = sourceParts.map((name) => fs.readFileSync(path.join(__dirname, 'main.parts', name), 'utf8')).join('');
module._compile(source, __filename);
