
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const hashFileAsync = require('../src/core/hash-file-async');

test('archive hashing yields to the event loop and preserves checksum correctness', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'async-mod-hash-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'mod.jar');
  const data = Buffer.alloc(8 * 1024 * 1024, 0x5a);
  fs.writeFileSync(file, data);
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const actual = await hashFileAsync(file);
  assert.equal(actual, crypto.createHash('sha1').update(data).digest('hex'));
  assert.equal(yielded, true);
  await assert.rejects(hashFileAsync(path.join(directory, 'missing.jar')));
});

const createFileHashCache = require('../src/core/file-hash-cache');
test('verified archive hashes share reads, detect replaced files and enforce cache bounds', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'verified-mod-hash-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'mod.jar'), other = path.join(directory, 'other.jar');
  const original = Buffer.alloc(1024 * 1024, 0x41);
  fs.writeFileSync(file, original);
  fs.writeFileSync(other, 'other');
  const cache = createFileHashCache({ maxEntries: 1 });
  const originalStream = fs.createReadStream;
  let reads = 0;
  fs.createReadStream = (...args) => { reads++; return originalStream(...args); };
  try {
    const [a, b] = await Promise.all([cache.read(file), cache.read(file)]);
    assert.equal(a, b);
    assert.equal(reads, 1);
    assert.equal(cache.readSync(file), a);
    assert.equal(await cache.read(file), a);
    assert.equal(reads, 1);
    fs.writeFileSync(file, Buffer.alloc(original.length, 0x42));
    const changed = await cache.read(file);
    assert.notEqual(changed, a);
    assert.equal(reads, 2);
    await cache.read(other);
    await cache.read(file);
    assert.equal(reads, 4, 'evicted files are verified again');
    await assert.rejects(cache.read(path.join(directory, 'missing.jar')));
  } finally { fs.createReadStream = originalStream; }
});
