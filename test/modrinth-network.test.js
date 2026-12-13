'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createModrinthNetwork, createModrinthIconCache } = require('../src/core/modrinth-network');

test('Modrinth DNS failures use the alternate transport with the same cancellation signal', async () => {
  const controller = new AbortController();
  const network = createModrinthNetwork({
    fetch: async () => { throw new TypeError('getaddrinfo ENOTFOUND api.modrinth.com'); },
    fallbackFetch: async (url, options) => {
      assert.equal(url, 'https://api.modrinth.com/v2/search');
      assert.equal(options.signal, controller.signal);
      return 'catalog';
    }
  });
  assert.equal(await network('https://api.modrinth.com/v2/search', { signal: controller.signal }), 'catalog');
  await assert.rejects(network('https://example.com/'), /ENOTFOUND/);
  controller.abort();
  await assert.rejects(network('https://api.modrinth.com/v2/search', { signal: controller.signal }), /ENOTFOUND/);
});

test('icon fallback coalesces requests and caches the actual image type', async () => {
  let calls = 0;
  const read = createModrinthIconCache({ fetch: async (_url, options) => {
    calls++;
    assert.equal(options.redirect, 'error');
    return new Response(Buffer.from('icon'), { headers: { 'content-type': 'image/webp' } });
  } });
  const url = 'https://cdn.modrinth.com/data/project/icon.webp';
  const icons = await Promise.all([read(url), read(url), read(url)]);
  assert.deepEqual(icons, Array(3).fill('data:image/webp;base64,aWNvbg=='));
  assert.equal(await read(url), icons[0]);
  assert.equal(calls, 1);
  await assert.rejects(read('https://example.com/icon.png'), /Invalid/);
  await assert.rejects(read('http://cdn.modrinth.com/icon.png'), /Invalid/);
});

test('failed or oversized icons are never cached as successful images', async () => {
  let calls = 0;
  const read = createModrinthIconCache({ fetch: async () => {
    calls++;
    return new Response(calls === 1 ? 'error page' : Buffer.alloc(512 * 1024 + 1), {
      headers: { 'content-type': calls === 1 ? 'text/html' : 'image/png' }
    });
  } });
  const url = 'https://cdn.modrinth.com/icon.png';
  await assert.rejects(read(url), /content type/);
  await assert.rejects(read(url), /too large/);
  assert.equal(calls, 2);
});

const renderer = fs.readFileSync(path.join(__dirname, '../app.parts/part-03.jsfrag'), 'utf8');
const searchMethod = renderer.slice(renderer.indexOf('  async searchModrinthMods(options = {})'),
  renderer.indexOf('  async searchCurseForgeInLauncher('));

for (const failure of ['ipc-error', 'rejected']) {
  test(`failed modpack search clears and rerenders the searching state (${failure})`, async () => {
    let status = '';
    let renderedLoading;
    const search = vm.runInNewContext(`({ ${searchMethod} }).searchModrinthMods`, {
      document: { getElementById: () => ({ value: '' }) },
      window: { electronAPI: { searchModrinthMods: async () => {
        if (failure === 'rejected') throw new Error('DNS unavailable');
        return { success: false, error: 'DNS unavailable' };
      } } }
    });
    const state = {
      modrinthProjectType: 'modpack', modrinthSearchRequestId: 0,
      getModrinthTypeConfig: () => ({ value: 'modpack', pluralLabel: 'Modpacks' }),
      getActiveModrinthPackSearchTarget: () => ({ versionId: '' }),
      getCachedModrinthSearch: () => null,
      updateModrinthSearchStatus: value => { status = value; },
      showNotification() {},
      renderModrinthResults() { renderedLoading = this.modrinthSearchInFlight; }
    };
    assert.equal(await search.call(state, { showLoading: false }), false);
    assert.equal(state.modrinthSearchInFlight, false);
    assert.equal(renderedLoading, false);
    assert.match(status, /DNS unavailable/);
  });
}

test('JSON request timeout remains active while the response body is read', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main.parts/part-03.jsfrag'), 'utf8').replace(/\r\n/g, '\n');
  const start = source.indexOf('async function fetchWithTimeout(');
  const end = source.indexOf('\n}\n', start) + 2;
  let timeoutCleared = false;
  const fetchWithTimeout = vm.runInNewContext(`(${source.slice(start, end)})`, {
    AbortController,
    setTimeout: () => 1,
    clearTimeout: () => { timeoutCleared = true; },
    fetchImpl: async () => ({ json: async () => {
      assert.equal(timeoutCleared, false);
      return { hits: [] };
    } })
  });
  const result = await fetchWithTimeout('https://api.modrinth.com/v2/search', {}, 1000, r => r.json());
  assert.equal(result.hits.length, 0);
  assert.equal(timeoutCleared, true);
});
