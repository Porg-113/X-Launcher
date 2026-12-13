'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const hashFile = require('../src/core/hash-file');
const { readZipEntry } = require('../src/core/zip-entry-reader');
const { hasZipEndOfCentralDirectory } = require('../src/core/robustness');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');
const Launcher = new Function(readSplitSource(path.join(root, 'app.js'))
  .replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('ZIP entry and end-record checks avoid reading entire bundled mod archives', () => {
  const archive = path.join(root, 'assets/required-mods/x-launcher-menu-26.3.jar');
  let bytes = 0;
  const previousRead = fs.readSync, previousReadFile = fs.readFileSync;
  fs.readSync = (...args) => { const count = previousRead(...args); bytes += count; return count; };
  fs.readFileSync = () => { throw new Error('Whole-file read attempted'); };
  try {
    const manifest = JSON.parse(readZipEntry(archive, 'fabric.mod.json'));
    assert.equal(manifest.id, 'x-client');
    assert.equal(readZipEntry(archive, 'entry-that-does-not-exist'), null);
    assert.equal(hasZipEndOfCentralDirectory(archive), true);
    assert.ok(bytes < fs.statSync(archive).size / 2, `Read ${bytes} bytes`);
  } finally { fs.readSync = previousRead; fs.readFileSync = previousReadFile; }
});

test('chunked hashes match SHA1 and SHA256 through partial reads and changed files', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chunked-hash-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'payload');
  let largestBuffer = 0;
  const fileSystem = { ...fs, readFileSync() { throw new Error('Whole-file read attempted'); },
    readSync(fd, buffer, offset, length, position) {
      largestBuffer = Math.max(largestBuffer, buffer.length);
      return fs.readSync(fd, buffer, offset, Math.min(length, 65521), position);
    } };
  for (const data of [Buffer.alloc(0), crypto.randomBytes(2500000), Buffer.from('changed')]) {
    fs.writeFileSync(file, data);
    for (const algorithm of ['sha1', 'sha256']) {
      assert.equal(hashFile(file, algorithm, fileSystem), crypto.createHash(algorithm).update(data).digest('hex'));
    }
  }
  assert.ok(largestBuffer <= 1024 * 1024);
  fs.writeFileSync(file, 'broken');
  assert.equal(readZipEntry(file, 'fabric.mod.json'), undefined);
});

test('parallel skin consumers share one decode and retry after a failed decode', async () => {
  const previousDocument = global.document;
  global.document = { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) };
  try {
    let decodes = 0;
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      skinTextureCache: new Map(),
      loadImageSource: async () => { decodes++; return { width: 64, height: 64 }; }
    });
    const textures = await Promise.all(Array.from({ length: 8 }, () => launcher.loadSkinTexture('same-skin')));
    assert.equal(decodes, 1);
    assert.ok(textures.every((texture) => texture === textures[0]));
    launcher.loadImageSource = async () => { throw new Error('bad image'); };
    await assert.rejects(launcher.loadSkinTexture('retry'), /bad image/);
    launcher.loadImageSource = async () => ({ width: 64, height: 64 });
    assert.ok(await launcher.loadSkinTexture('retry'));
    for (let i = 0; i < 40; i++) await launcher.loadSkinTexture(`skin-${i}`);
    assert.ok(launcher.skinTextureCache.size <= 32);
  } finally { global.document = previousDocument; }
});

test('offscreen Skins preview does no drawing and visible unchanged previews reuse their frame', async () => {
  const previousDocument = global.document;
  let visible = false, draws = 0;
  const element = { setAttribute() {}, classList: { toggle() {}, contains: () => visible } };
  global.document = { getElementById: () => element };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      lowPerformanceMode: true, getActiveCapeTextureSource: () => '',
      renderSkinFrontPreviewCanvas: async () => { draws++; return true; }
    });
    const skin = { previewDataUrl: 'skin-one', variant: 'slim' };
    await launcher.renderSkinPreview(skin);
    assert.equal(draws, 0);
    visible = true;
    await launcher.renderSkinPreview(skin);
    await launcher.renderSkinPreview(skin);
    assert.equal(draws, 1);
    await launcher.renderSkinPreview({ ...skin, variant: 'classic' });
    assert.equal(draws, 2);
    launcher.renderSkinFrontPreviewCanvas = async () => { throw new Error('bad preview'); };
    await assert.rejects(launcher.renderSkinPreview({ previewDataUrl: 'bad-skin' }), /bad preview/);
    launcher.renderSkinFrontPreviewCanvas = async () => { draws++; return true; };
    await launcher.renderSkinPreview({ ...skin, variant: 'classic' });
    assert.equal(draws, 3, 'a failed preview must allow the previous skin to render again');
  } finally { global.document = previousDocument; }
});
