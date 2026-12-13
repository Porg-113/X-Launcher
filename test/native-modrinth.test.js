'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const createNativeModrinth = require('../src/core/native-modrinth');

test('cached catalogs and icon batches return without spawning Rust and preserve each URL', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-native-modrinth-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const entries = Array.from({ length: 12 }, (_, index) => ({
    url: `https://cdn.modrinth.com/data/project${index}/icon.png`,
    type: 'image/png', data: Buffer.from(`icon${index}`).toString('base64')
  }));
  entries.push({ url: 'https://api.modrinth.com/v2/search?query=test', type: 'application/json',
    data: Buffer.from(JSON.stringify({ hits: [{ project_id: 'test' }] })).toString('base64') });
  for (const entry of entries) {
    const key = crypto.createHash('sha256').update(entry.url).digest('hex');
    fs.writeFileSync(path.join(directory, `${key}.json`), JSON.stringify(entry));
  }
  const fetch = createNativeModrinth(directory, { exec() { assert.fail('cache hits must not start a subprocess'); } });
  const result = await fetch(entries.map(entry => entry.url));
  assert.equal(result.length, entries.length, 'rebuild native helper with npm run build:native');
  assert.deepEqual(result.sort((a,b) => a.url.localeCompare(b.url)), entries.sort((a,b) => a.url.localeCompare(b.url)));
  assert.deepEqual(await fetch(['https://example.com/icon.png', 'http://cdn.modrinth.com/a']), []);
  const controller = new AbortController(); controller.abort();
  assert.deepEqual(await fetch(entries.map(entry => entry.url), { signal: controller.signal }), []);
});
