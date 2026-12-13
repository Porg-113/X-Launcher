'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const createUpdater = require('../src/desktop/updater');
test('the native updater never downloads an Electron installer from the old feed', async () => {
  const updater = createUpdater({ app: { getVersion: () => '1.0.0' }, fetch: async () => Response.json({ assets: [{ name: 'X-2.0.0.exe' }] }) });
  const result = await updater.checkForUpdates();
  assert.equal(result.updateInfo.version, '1.0.0');
  assert.equal(updater.installerPath, undefined);
});
test('native updates verify downloaded bytes before announcing an installer', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-native-update-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const payload = Buffer.from('native installer fixture');
  const prefix = 'https://github.com/Porg-113/X-Launcher/releases/download/v1.1.0/';
  const metadata = { version: '1.1.0', file: 'X-Tauri-1.1.0.exe', size: payload.length, sha512: crypto.createHash('sha512').update(payload).digest('base64') };
  const fetch = async raw => {
    const url = String(raw);
    if (url.endsWith('/latest')) return Response.json({ assets: [
      { name: 'tauri-update.json', browser_download_url: prefix + 'tauri-update.json' },
      { name: metadata.file, browser_download_url: prefix + metadata.file }
    ] });
    if (url.endsWith('.json')) return Response.json(metadata);
    return new Response(payload);
  };
  const updater = createUpdater({ app: { getVersion: () => '1.0.0', getPath: () => directory }, fetch });
  updater.autoDownload = true;
  let downloaded = 0;
  updater.on('update-downloaded', () => downloaded++);
  await updater.checkForUpdates();
  assert.equal(downloaded, 1);
  assert.deepEqual(fs.readFileSync(updater.installerPath), payload);
  metadata.sha512 = crypto.createHash('sha512').update('wrong bytes').digest('base64');
  await assert.rejects(updater.checkForUpdates(), /checksum mismatch/);
  assert.equal(downloaded, 1);
});
