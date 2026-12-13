'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { uploadInstaller } = require('../scripts/upload-installer');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'x-release-upload-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'dist'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  fs.writeFileSync(path.join(root, 'dist/X-1.2.3.exe'), 'fixture');
  fs.writeFileSync(path.join(root, 'dist/X-1.2.3-app.zip'), 'payload');
  fs.writeFileSync(path.join(root, 'dist/prelaunch.json'), JSON.stringify({ schema: 1, version: '1.2.3', size: 7,
    sha512: require('node:crypto').createHash('sha512').update('payload').digest('base64') }));
  return root;
}

test('failed release verification makes no GitHub requests', t => {
  const root = fixture(t), calls = [];
  assert.throws(() => uploadInstaller((command, args) => { calls.push(command); return { status: 1 }; }, root), /verification failed/);
  assert.deepEqual(calls, ['powershell.exe']);
  assert.equal(fs.existsSync(path.join(root, 'dist/latest.yml')), false);
});

test('assets upload to a draft before publication; upload failure leaves draft unpublished', t => {
  const root = fixture(t);
  for (const uploadFails of [true, false]) {
    const calls = [];
    uploadFails ? assert.throws(() => uploadInstaller(run, root), /Upload/) : uploadInstaller(run, root);
    function run(command, args) {
      calls.push({ command, args });
      if (command === 'gh' && args[0] === 'release' && args[1] === 'view') return { status: 1 };
      if (args.includes('upload') && uploadFails) return { status: 1 };
      return { status: 0 };
    }
    const create = calls.findIndex(call => call.args.includes('create'));
    const upload = calls.findIndex(call => call.args.includes('upload'));
    const publish = calls.findIndex(call => call.args.includes('--draft=false'));
    assert.ok(calls[upload].args.includes(path.join(root, 'dist/prelaunch.json')));
    assert.ok(calls[upload].args.includes(path.join(root, 'dist/X-1.2.3-app.zip')));
    assert.ok(create < upload);
    assert.ok(calls[create].args.includes('--draft'));
    assert.equal(calls[create].args[calls[create].args.indexOf('--title') + 1], 'X Launcher 1.2.3');
    assert.equal(calls[create].args[calls[create].args.indexOf('--notes') + 1], 'X Launcher 1.2.3');
    if (!uploadFails) {
      assert.equal(calls[publish].args[calls[publish].args.indexOf('--title') + 1], 'X Launcher 1.2.3');
      assert.equal(calls[publish].args[calls[publish].args.indexOf('--notes') + 1], 'X Launcher 1.2.3');
    }
    assert.equal(publish > upload, !uploadFails);
  }
});

test('published releases are never overwritten', t => {
  const root = fixture(t), calls = [];
  assert.throws(() => uploadInstaller((command, args) => {
    calls.push(args);
    return { status: args.includes('--jq') ? 1 : 0 };
  }, root), /immutable/);
  assert.equal(calls.some(args => args.includes('upload')), false);
});
