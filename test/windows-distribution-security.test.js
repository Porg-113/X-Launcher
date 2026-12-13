'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const security = require('../src/core/windows-security');
const { createUpdateRecovery } = require('../src/core/update-recovery');

test('native update launcher starts PowerShell and leaves its ready marker', {
  skip: process.platform !== 'win32'
}, t => {
  const helper = path.resolve(__dirname, '../assets/native/fast-restart.exe');
  if (!fs.existsSync(helper)) return t.skip('native helper has not been built');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-update-launcher-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const script = path.join(directory, 'fixture.ps1');
  const ready = path.join(directory, 'ready');
  const completed = path.join(directory, 'completed');
  fs.writeFileSync(script, '[IO.File]::WriteAllText($env:X_TEST_READY, "ready"); Start-Sleep -Milliseconds 300; [IO.File]::WriteAllText($env:X_TEST_COMPLETED, "done")');
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(helper, ['--launch-supervisor', powershell, script, path.join(directory, 'journal.json'), 'test-token'], {
    windowsHide: true, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, X_TEST_READY: ready, X_TEST_COMPLETED: completed }
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.equal(fs.readFileSync(ready, 'utf8'), 'ready');
  const deadline = Date.now() + 6000;
  while (!fs.existsSync(completed) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
  assert.equal(fs.readFileSync(completed, 'utf8'), 'done');
});

test('HTTPS guard blocks cleartext and accepts encrypted release downloads', () => {
  let listener;
  security.enforceUpdateHttps({ webRequest: { onBeforeRequest(_filter, callback) { listener = callback; } } });
  for (const [url, cancel] of [['https://github.com/a', false], ['https://release-assets.githubusercontent.com/a', false], ['http://example.org/update.exe', true], ['file:///C:/update.exe', true]]) {
    listener({ url }, result => assert.equal(result.cancel, cancel));
  }
  assert.deepEqual(security.assertTrustedUpdateSource({ provider: 'github', owner: 'Porg-113', repo: 'X-Launcher' }), []);
  assert.throws(() => security.assertTrustedUpdateSource({ provider: 'github', owner: 'other', repo: 'X-Launcher' }));
  assert.throws(() => security.assertTrustedUpdateSource({ provider: 'generic', url: 'http://example.org' }));
});

test('update integrity uses SHA-512 without requiring Authenticode', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-update-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'update.exe');
  fs.writeFileSync(file, 'installer fixture');
  const hash = await security.sha512(file);
  assert.deepEqual(await security.verifyUpdateFile(file, { sha512: hash }), { sha512: hash });
  await assert.rejects(security.verifyUpdateFile(file, { sha512: 'invalid' }), /SHA-512/);
  fs.appendFileSync(file, 'tampered');
  await assert.rejects(security.verifyUpdateFile(file, { sha512: hash }), /does not match/);
});

test('recovery retains the previous installer and confirms only the target version', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-recovery-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const previousInstaller = path.join(directory, 'old.exe');
  fs.writeFileSync(previousInstaller, 'previous installer fixture');
  const logger = { info() {}, warn() {}, error() {} };
  const recovery = createUpdateRecovery({ configDir: directory, logger });
  const journal = await recovery.prepare({ previousInstaller, currentVersion: '1', targetVersion: '2' });
  assert.equal(journal.rollbackAvailable, true);
  const read = () => JSON.parse(fs.readFileSync(path.join(directory, 'update-recovery/journal.json')));
  recovery.markHealthy('1');
  assert.equal(read().status, 'prepared');
  recovery.markHealthy('2');
  assert.equal(read().status, 'healthy');
});

test('blocked atomic replacement preserves the previous configuration', t => {
  const { createRobustness } = require('../src/core/robustness');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-atomic-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'config.json');
  fs.writeFileSync(file, '{"keep":true}');
  const robustness = createRobustness({ configDir: directory });
  const rename = fs.renameSync;
  try {
    fs.renameSync = (source, destination) => {
      if (destination === file) throw Object.assign(new Error('Windows access denied'), { code: 'EPERM' });
      return rename(source, destination);
    };
    assert.throws(() => robustness.writeJsonFileAtomic(file, { keep: false }), { code: 'EPERM' });
    assert.equal(fs.readFileSync(file, 'utf8'), '{"keep":true}');
  } finally { fs.renameSync = rename; }
});

test('supervisor launch failure leaves a recoverable journal and never reports ready', async t => {
  const { EventEmitter } = require('node:events');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-supervisor-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const script = path.join(directory, 'source.ps1');
  const restartHelper = path.join(directory, 'fast-restart.exe');
  fs.writeFileSync(script, '# fixture');
  fs.writeFileSync(restartHelper, 'fixture');
  const recovery = createUpdateRecovery({ configDir: directory, logger: { info() {}, warn() {}, error() {} },
    spawnImpl(exe, args, options) {
      assert.equal(path.basename(exe), `update-launcher-${JSON.parse(fs.readFileSync(path.join(directory, 'update-recovery/journal.json'), 'utf8')).token}.exe`);
      assert.equal(args[0], '--launch-supervisor');
      assert.equal(args[1], path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
      assert.equal(fs.existsSync(args[2]), true);
      assert.equal(args[3], path.join(directory, 'update-recovery/journal.json'));
      assert.equal(args[4], JSON.parse(fs.readFileSync(path.join(directory, 'update-recovery/journal.json'), 'utf8')).token);
      assert.equal(options.windowsHide, true);
      const child = new EventEmitter();
      process.nextTick(() => child.emit('error', new Error('PowerShell blocked')));
      return child;
    } });
  await recovery.prepare({ currentVersion: '1', targetVersion: '2', restartHelper });
  await assert.rejects(recovery.startSupervisor(script), /PowerShell blocked/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'update-recovery/journal.json'))).status, 'prepared');
});

test('recovery blocks failed versions and corrupted journals across restarts', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-failed-release-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const recovery = createUpdateRecovery({ configDir: directory, logger: { error() {} } });
  const journal = path.join(directory, 'update-recovery/journal.json');
  fs.mkdirSync(path.dirname(journal));
  fs.writeFileSync(journal, JSON.stringify({ status: 'recovered', targetVersion: '2' }));
  assert.equal(recovery.isFailedVersion('2'), true);
  assert.equal(recovery.isFailedVersion('3'), false);
  fs.writeFileSync(journal, '{interrupted');
  assert.equal(recovery.isFailedVersion('3'), true);
});
