'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createContentKey, createContentOperationStore } = require('../src/core/content-operation-store');

const silentLogger = { info() {}, warn() {} };

test('content keys include source, type, profile, project and file identity', () => {
  assert.equal(createContentKey({
    source: 'modrinth', projectType: 'resourcepack', contextKey: 'pack:One', projectId: 'abc', fileId: 'v1'
  }), 'modrinth:resourcepack:pack:one:abc:v1');
});

test('duplicate install requests share one operation and publish verified states', async () => {
  const store = createContentOperationStore({ logger: silentLogger });
  const states = [];
  store.subscribe((entry) => states.push(entry.state));
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const descriptor = { source: 'modrinth', projectType: 'resourcepack', projectId: 'abc', contextKey: 'global' };
  const worker = async () => {
    calls += 1;
    await gate;
    return { success: true, path: 'pack.zip' };
  };
  const first = store.install(descriptor, worker, async () => ({ ok: true, path: 'pack.zip', fileId: 'file-v1' }));
  const second = store.install(descriptor, worker, async () => ({ ok: true }));
  assert.strictEqual(first, second);
  release();
  await first;
  assert.equal(calls, 1);
  assert.deepEqual(states, ['downloading', 'verifying', 'installed']);
  assert.equal(store.list()[0].path, 'pack.zip');
});

test('failed verification never publishes installed and remains retryable', async () => {
  const store = createContentOperationStore({ logger: silentLogger });
  const descriptor = { source: 'modrinth', projectType: 'mod', projectId: 'broken' };
  await assert.rejects(
    store.install(descriptor, async () => ({ success: true }), async () => ({ ok: false, error: 'missing file' })),
    /missing file/
  );
  const status = store.list()[0];
  assert.equal(status.state, 'error');
  assert.equal(status.retryable, true);
});

test('stale inventory updates cannot overwrite an active install', async () => {
  const store = createContentOperationStore({ logger: silentLogger });
  const descriptor = { source: 'modrinth', projectType: 'mod', projectId: 'abc' };
  let release;
  const operation = store.install(descriptor, async () => {
    await new Promise((resolve) => { release = resolve; });
    return { success: true, path: 'abc.jar' };
  }, async () => ({ ok: true, path: 'abc.jar' }));
  store.setNotInstalled(descriptor);
  assert.equal(store.list()[0].state, 'downloading');
  release();
  await operation;
  assert.equal(store.list()[0].state, 'installed');
});

test('removal publishes removing and only then not_installed', async () => {
  const store = createContentOperationStore({ logger: silentLogger });
  const states = [];
  store.subscribe((entry) => states.push(entry.state));
  const descriptor = { source: 'modrinth', projectType: 'resourcepack', projectId: 'abc' };
  await store.remove(descriptor, async () => ({ success: true }));
  assert.deepEqual(states, ['removing', 'not_installed']);
});

test('removal verification prevents a false not_installed result', async () => {
  const store = createContentOperationStore({ logger: silentLogger });
  const descriptor = { source: 'modrinth', projectType: 'resourcepack', projectId: 'abc' };
  await assert.rejects(
    store.remove(descriptor, async () => ({ success: true }), async () => ({ ok: false, error: 'file remains' })),
    /file remains/
  );
  assert.equal(store.find(descriptor).state, 'error');
});
