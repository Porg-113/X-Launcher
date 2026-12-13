'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { confirmVisibleStartup } = require('../src/core/prelaunch-health');

test('health acknowledgement requires a visible live renderer and identifies version, process and attempt', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-prelaunch-health-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'health.json');
  const environment = { X_LAUNCHER_HEALTH_FILE: file, X_LAUNCHER_HEALTH_TOKEN: 'attempt-123' };
  const hidden = { isDestroyed: () => false, isVisible: () => false };
  assert.equal(confirmVisibleStartup(hidden, '2.0.0', environment), false);
  assert.equal(fs.existsSync(file), false);
  assert.equal(confirmVisibleStartup({ isDestroyed: () => true }, '2.0.0', environment), false);
  assert.equal(confirmVisibleStartup({ isDestroyed: () => false, isVisible: () => true }, '2.0.0', environment), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { token: 'attempt-123', version: '2.0.0', pid: process.pid });
  assert.equal(environment.X_LAUNCHER_HEALTH_TOKEN, undefined);
  assert.equal(fs.readdirSync(directory).length, 1);
});

test('corrupt prelaunch release payload never reaches GitHub', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-prelaunch-upload-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, 'dist'));
  fs.writeFileSync(path.join(directory, 'package.json'), '{"version":"2.0.0"}');
  fs.writeFileSync(path.join(directory, 'dist/X-2.0.0.exe'), 'fixture');
  fs.writeFileSync(path.join(directory, 'dist/X-2.0.0-app.zip'), 'corrupt');
  fs.writeFileSync(path.join(directory, 'dist/prelaunch.json'), '{"schema":1,"version":"2.0.0","size":7,"sha512":"wrong"}');
  const calls = [];
  assert.throws(() => require('../scripts/upload-installer').uploadInstaller((command) => { calls.push(command); return { status: 0 }; }, directory), /verification failed/);
  assert.deepEqual(calls, ['powershell.exe']);
});
