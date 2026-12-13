'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');

test('plain Node backend retains every IPC operation used by the existing UI', async t => {
  const child = spawn(process.execPath, ['src/desktop/service.js'], { cwd: root, windowsHide: true,
    env: { ...process.env, X_LAUNCHER_TAURI: '1', X_LAUNCHER_PACKAGED: '0' } });
  t.after(() => child.kill());
  child.stderr.resume();
  let next = 0;
  const waiting = new Map();
  let readyResolve;
  const ready = new Promise(resolve => { readyResolve = resolve; });
  readline.createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line);
    if (message.type === 'ready') readyResolve(message.channels);
    if (message.type === 'reply') {
      const pending = waiting.get(message.id); waiting.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error)); else pending?.resolve(message.result);
    }
    if (message.type === 'host') child.stdin.write(JSON.stringify({ type: 'host-reply', id: message.id, result: null }) + '\n');
  });
  function invoke(channel) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ type: 'invoke', id, channel, args: [] }) + '\n');
    });
  }
  const channels = await ready;
  const preload = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8');
  for (const match of preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)) assert.ok(channels.includes(match[1]), `Missing command ${match[1]}`);
  const [version, packs, minecraftPath] = await Promise.all(['get-app-version', 'get-packs', 'get-minecraft-path'].map(invoke));
  assert.equal(version.success, true);
  assert.equal(version.version, require('../package.json').version);
  assert.equal(packs.success, true);
  assert.ok(Array.isArray(packs.packs));
  assert.equal(typeof minecraftPath, 'string');
  child.stdin.write(JSON.stringify({ type: 'window-event', windowId: 1, event: 'state', maximized: true, minimized: false }) + '\n');
  assert.equal((await invoke('get-window-state')).maximized, true);
  assert.equal((await invoke('window-toggle-maximize')).maximized, false);
});

test('npm exposes Electron and native desktop start commands', () => {
  const scripts = require('../package.json').scripts;
  assert.equal(scripts.start, 'node scripts/start-desktop.js --electron');
  assert.equal(scripts['start:native'], 'node scripts/start-desktop.js --build-native');
  assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /<header\b[^>]*\bdata-tauri-drag-region(?=[\s>])/u);
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'src-tauri/capabilities/main.json'), 'utf8')).permissions.includes('core:window:allow-start-dragging'));
});

test('Rust background requests reuse one running process and own archive cache writes', async t => {
  const service = require('../src/core/native-background-service');
  const helper = process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader';
  if (!fs.existsSync(path.join(root, 'assets/native', helper))) return t.skip('Run npm run build:native to test the Rust service');
  const replies = await Promise.all(Array.from({ length: 4 }, () => service.request('ping', {})));
  assert.equal(new Set(replies.map(reply => reply.pid)).size, 1);
  assert.ok(replies.every(reply => reply.backend === 'rust'));
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'x-rust-archive-service-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'archive-metadata-v2.json');
  const entry = { path: 'cached.jar', stamp: 'unchanged', entries: [['fabric.mod.json', 'e30=']] };
  assert.equal(await service.request('archive-cache', { file, operation: 'write', files: [entry] }), true);
  assert.deepEqual(await service.request('archive-cache', { file, operation: 'read', files: ['cached.jar', 'missing.jar'] }), [entry]);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 2);
  service.close();
});

test('native drops use the existing type-aware drop handler', () => {
  let onDrop, dispatched;
  const document = { addEventListener() {}, getElementById: () => ({ dispatchEvent: event => { dispatched = event; } }) };
  const window = { launcher: { activeSectionId: 'mods' }, __TAURI__: {
    event: { listen: () => Promise.resolve() },
    webviewWindow: { getCurrentWebviewWindow: () => ({ onDragDropEvent: callback => { onDrop = callback; } }) }
  } };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(root, 'src/desktop/browser-bridge.js'), 'utf8'), { window, document, Event });
  onDrop({ payload: { type: 'drop', paths: ['C:\\packs\\example.zip'] } });
  assert.equal(dispatched.type, 'drop');
  assert.equal(dispatched.dataTransfer.files[0].path, 'C:\\packs\\example.zip');
  assert.equal(dispatched.dataTransfer.files[0].name, 'example.zip');
});
