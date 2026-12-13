'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const readSplitSource = require('./read-split-source');
const createStore = require('../src/core/modrinth-icon-store');

test('persisted Rust icons are read directly and remain available offline', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-icon-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const url = 'https://cdn.modrinth.com/data/a/icon.png';
  const file = path.join(directory, `${crypto.createHash('sha256').update(url).digest('hex')}.json`);
  fs.writeFileSync(file, JSON.stringify({ url, type: 'image/png', data: 'aWNvbg==' }));
  const store = createStore({ directory, fetch: () => assert.fail('cached icons must not use the network') });
  assert.equal(await store.cached(url), 'data:image/png;base64,aWNvbg==');
  fs.unlinkSync(file);
  assert.equal(await store(url), 'data:image/png;base64,aWNvbg==', 'memory hits require no filesystem access');
  assert.equal(await store.cached('https://cdn.modrinth.com/missing.png'), '');
  await assert.rejects(store('https://example.com/a'), /Invalid/);
});

test('a slow icon does not delay a ready icon or the renderer', async () => {
  const Launcher = new Function(readSplitSource(path.join(__dirname, '../app.js'))
    .replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();
  const previousWindow = global.window;
  let resolveSlow;
  const slow = new Promise(resolve => { resolveSlow = resolve; });
  global.window = { electronAPI: { getModrinthIcon: url => url.endsWith('/slow') ? slow : Promise.resolve('data:image/png;base64,ZmFzdA==') } };
  try {
    const images = ['slow', 'fast'].map(name => ({
      dataset: { iconUrl: `https://cdn.modrinth.com/${name}` }, isConnected: true,
      src: '', getAttribute() { return this.src; }
    }));
    const launcher = Object.create(Launcher.prototype);
    launcher.observeModrinthImages({ querySelectorAll: () => images });
    await launcher.modrinthIconRequests.get('https://cdn.modrinth.com/fast');
    await Promise.resolve();
    assert.equal(images[1].src, 'data:image/png;base64,ZmFzdA==');
    assert.equal(images[0].src, '');
    resolveSlow('data:image/png;base64,c2xvdw==');
    await launcher.modrinthIconRequests.get('https://cdn.modrinth.com/slow');
    await Promise.resolve();
    assert.equal(images[0].src, 'data:image/png;base64,c2xvdw==');
  } finally { global.window = previousWindow; }
});
