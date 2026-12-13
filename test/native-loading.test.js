'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const vm = require('node:vm');
const createImagePreviewCache = require('../src/core/image-preview-cache');
const root = path.join(__dirname, '..');
const helper = path.join(root, 'assets/native', process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader');

function archive(entries) {
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const filename = Buffer.from(name), data = Buffer.from(content);
    const compressed = zlib.deflateRawSync(data);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(zlib.crc32(data), 14);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10); central.writeUInt32LE(zlib.crc32(data), 16);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    localParts.push(local, filename, compressed); centralParts.push(central, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const central = Buffer.concat(centralParts), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(centralParts.length / 2, 8);
  end.writeUInt16LE(centralParts.length / 2, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, end]);
}

test('Rust loads compressed manifests and icons, invalidates replacements and skips corrupt archives', async (t) => {
  if (!fs.existsSync(helper)) return t.skip('Run npm run build:native to test the optional Rust helper');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-loading-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'mod with spaces.jar');
  const corrupt = path.join(directory, 'corrupt.jar');
  const missing = path.join(directory, 'missing.jar');
  const oversized = path.join(directory, 'oversized.jar');
  const nestedManifest = JSON.stringify({ id: 'nested_dependency', version: '2.0.0' });
  const nestedName = 'META-INF/jars/dependency.jar';
  const manifest = JSON.stringify({ id: 'test', version: '1', icon: { '128': 'icon.png' }, jars: [{ file: nestedName }] });
  fs.writeFileSync(file, archive({ 'fabric.mod.json': manifest, 'icon.png': 'icon-data',
    [nestedName]: archive({ 'fabric.mod.json': nestedManifest, 'unused.bin': Buffer.alloc(2 * 1024 * 1024) }) }));
  fs.writeFileSync(corrupt, 'not a zip');
  fs.writeFileSync(oversized, archive({ 'fabric.mod.json': ' '.repeat(512 * 1024 + 1) }));
  const loader = require('../src/core/native-file-loader');
  loader.configureCache(path.join(directory, 'cache'));
  await Promise.all([loader.primeArchives([file, corrupt, missing, oversized]), loader.primeArchives([file])]);
  assert.equal(loader.getEntry(file, 'fabric.mod.json').toString(), manifest);
  assert.equal(loader.getEntry(file, 'icon.png').toString(), 'icon-data');
  assert.equal(loader.getEntry(file, `${nestedName}!/fabric.mod.json`).toString(), nestedManifest);
  assert.equal(loader.getEntry(file, nestedName), undefined, 'only nested metadata should cross the process boundary');
  assert.equal(loader.getEntry(corrupt, 'fabric.mod.json'), undefined);
  assert.equal(loader.getEntry(missing, 'fabric.mod.json'), undefined);
  assert.equal(loader.getEntry(oversized, 'fabric.mod.json'), undefined);
  const secondProfileFile = path.join(directory, 'other-profile.jar');
  fs.writeFileSync(secondProfileFile, archive({ 'fabric.mod.json': '{"id":"other-profile"}' }));
  await loader.primeArchives([secondProfileFile]);
  // A fresh process must restore unchanged entries without spawning Rust again.
  const child = require('node:child_process').spawnSync(process.execPath, ['-e', `
    require('node:child_process').execFile = () => { throw new Error('cache miss spawned helper'); };
    const loader = require(${JSON.stringify(path.join(root, 'src/core/native-file-loader'))});
    loader.configureCache(${JSON.stringify(path.join(directory, 'cache'))});
    loader.primeArchives([${JSON.stringify(file)}]).then(async () => {
      require('node:assert/strict').equal(loader.getEntry(${JSON.stringify(file)}, 'icon.png').toString(), 'icon-data');
      await loader.primeArchives([${JSON.stringify(secondProfileFile)}]);
      require('node:assert/strict').equal(loader.getEntry(${JSON.stringify(secondProfileFile)}, 'fabric.mod.json').toString(), '{"id":"other-profile"}');
    });
  `], { encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 0, child.stderr);
  fs.writeFileSync(file, archive({ 'fabric.mod.json': '{"id":"changed"}' }));
  assert.equal(loader.getEntry(file, 'fabric.mod.json'), undefined);
  await loader.primeArchives([file]);
  assert.equal(loader.getEntry(file, 'fabric.mod.json').toString(), '{"id":"changed"}');
  fs.writeFileSync(file, archive({ 'fabric.mod.json': '{invalid-json' }));
  await loader.primeArchives([file]);
  assert.equal(loader.getEntry(file, 'fabric.mod.json').toString(), '{invalid-json');
  fs.unlinkSync(file);
  assert.equal(loader.getEntry(file, 'fabric.mod.json'), undefined);
});

test('large persisted archive caches are parsed outside the main process and return only requested files', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-cache-worker-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'cached.jar');
  fs.writeFileSync(file, 'unchanged archive fixture');
  const stat = fs.statSync(file, { bigint: true });
  const cacheFile = path.join(directory, 'archive-metadata-v2.json');
  fs.writeFileSync(cacheFile, JSON.stringify({ version: 2, files: [
    { path: file, stamp: `${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
      entries: [['fabric.mod.json', Buffer.from('{"id":"cached"}').toString('base64')]] },
    { path: 'unrequested.jar', stamp: 'unused', entries: [['icon.png', 'A'.repeat(16 * 1024 * 1024)]] }
  ] }));
  const read = fs.promises.readFile;
  fs.promises.readFile = async (name, ...args) => {
    assert.notEqual(name, cacheFile, 'the main process must never load the full JSON cache');
    return read.call(fs.promises, name, ...args);
  };
  try {
    const loader = require('../src/core/native-file-loader');
    loader.configureCache(directory);
    await loader.primeArchives([file]);
    assert.equal(loader.getEntry(file, 'fabric.mod.json').toString(), '{"id":"cached"}');
  } finally { fs.promises.readFile = read; }
});

test('skin previews reuse reads, invalidate changed files and evict when memory is full', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-cache-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  let reads = 0;
  const reader = createImagePreviewCache({ maxBytes: 60, fsModule: {
    statSync: fs.statSync,
    readFileSync: (...args) => { reads++; return fs.readFileSync(...args); }
  } });
  const a = path.join(directory, 'a.png'), b = path.join(directory, 'b.png');
  fs.writeFileSync(a, 'a'); fs.writeFileSync(b, 'b');
  assert.equal(reader(a), reader(a)); assert.equal(reads, 1);
  reader(b); reader(a); assert.equal(reads, 3);
  fs.writeFileSync(a, 'changed');
  assert.equal(reader(a), 'data:image/png;base64,' + Buffer.from('changed').toString('base64'));
  assert.equal(reads, 4);
});

test('bundled renderer loads once and falls back to all fragments on read failure', async () => {
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  for (const failBundle of [false, true]) {
    const requests = [];
    let execute;
    const completed = new Promise((resolve) => { execute = resolve; });
    class Request {
      open(_method, url) { this.url = url; }
      send() {
        requests.push(this.url);
        this.status = failBundle && this.url.endsWith('app.bundle.js') ? 404 : 200;
        this.responseText = '';
        queueMicrotask(() => this.onload());
      }
    }
    vm.runInNewContext(source, {
      window: { electronAPI: { rendererBundleAvailable: true } },
      document: { currentScript: { src: 'file:///launcher/app.js' } },
      URL, XMLHttpRequest: Request, Function: () => () => execute(), console
    });
    await completed;
    assert.equal(requests.length, failBundle ? 5 : 1);
  }
});
