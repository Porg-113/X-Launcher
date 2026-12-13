'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBackgroundTasks } = require('../src/core/background-tasks');
const copyWithProgress = require('../src/core/copy-with-progress');

test('concurrent operations retain independent progress and only finish at 100 after success', async () => {
  const store = createBackgroundTasks();
  const events = [];
  store.subscribe(status => events.push(status));
  let finishA, finishB;
  const a = store.run('Profile A', async () => {
    store.report(10, 'Files', 60);
    store.downloadProgress('a.jar', 50, 100);
    await new Promise(resolve => { finishA = resolve; });
    store.report(90, 'Save');
    return { success: true };
  });
  const b = store.run('Mod B', async () => {
    store.report(20, 'Download', 80);
    store.downloadProgress('b.jar', 25, 100);
    await new Promise(resolve => { finishB = resolve; });
    return { success: false, error: 'Download failed' };
  });
  assert.equal(store.list().length, 2);
  assert.equal(store.list()[0].progress, 35);
  assert.equal(store.list()[1].progress, 35);
  assert.notEqual(store.list()[0].id, store.list()[1].id);
  finishB();
  await b;
  assert.equal(store.list()[1].state, 'error');
  assert.equal(store.list()[1].progress, 35);
  assert.equal(store.list()[0].state, 'running');
  finishA();
  await a;
  const firstEvents = events.filter(event => event.title === 'Profile A');
  assert.ok(firstEvents.slice(0, -1).every(event => event.progress < 100));
  assert.equal(firstEvents.at(-1).progress, 100);
  assert.equal(firstEvents.at(-1).state, 'finished');
});

test('phase progress is monotonic, failures stay failed, and completed snapshots expire', async () => {
  let clock = 0;
  const store = createBackgroundTasks({ now: () => clock });
  await assert.rejects(store.run('Broken', async () => {
    store.report(10, 'Copy', 80);
    store.phaseProgress(50);
    assert.equal(store.list()[0].progress, 45);
    store.report(5, 'Retry');
    assert.equal(store.list()[0].progress, 45);
    throw new Error('Disk full');
  }), /Disk full/);
  assert.equal(store.list()[0].state, 'error');
  assert.equal(store.list()[0].detail, 'Disk full');
  clock = 16000;
  assert.deepEqual(store.list(), []);
  store.report(99, 'No active operation');
  assert.deepEqual(store.list(), []);
});

test('profile file copies report completed bytes and preserve empty folders and original files', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-copy-progress-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const source = path.join(temp, 'source'), destination = path.join(temp, 'destination');
  fs.mkdirSync(path.join(source, 'empty'), { recursive: true });
  fs.writeFileSync(path.join(source, 'a.jar'), '123');
  fs.writeFileSync(path.join(source, 'b.jar'), '1234567');
  const progress = [];
  await copyWithProgress([[source, destination]], fraction => progress.push(fraction));
  assert.deepEqual(progress, [0.3, 1]);
  assert.equal(fs.readFileSync(path.join(destination, 'b.jar'), 'utf8'), '1234567');
  assert.ok(fs.statSync(path.join(destination, 'empty')).isDirectory());
  assert.equal(fs.readFileSync(path.join(source, 'a.jar'), 'utf8'), '123');
  await assert.rejects(copyWithProgress([[source, destination]]), /exist/i);
});
