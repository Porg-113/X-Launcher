'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { checkAssetInventory } = require('../src/core/asset-inventory');
const createRequestCache = require('../src/core/successful-request-cache');
const readSplitSource = require('./read-split-source');

test('asset checks validate every object with bounded asynchronous file access', async () => {
  const assets = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [String(i), { hash: i.toString(16).padStart(40, '0'), size: 100 }]));
  let running = 0, peak = 0, inspected = 0;
  const fsModule = { promises: {
    readFile: async () => JSON.stringify({ objects: assets }),
    stat: async () => {
      running++; peak = Math.max(peak, running);
      await new Promise(resolve => setImmediate(resolve));
      running--; inspected++;
      return { isFile: () => true, size: 100 };
    }
  } };
  assert.equal(await checkAssetInventory('index', 'objects', { fsModule, concurrency: 8 }), true);
  assert.equal(inspected, 50);
  assert.ok(peak > 1 && peak <= 8);
  fsModule.promises.stat = async () => ({ isFile: () => true, size: 99 });
  assert.equal(await checkAssetInventory('index', 'objects', { fsModule }), false);
  fsModule.promises.stat = async () => { throw new Error('missing'); };
  assert.equal(await checkAssetInventory('index', 'objects', { fsModule }), false);
  fsModule.promises.readFile = async () => '{"objects":{"bad":{"hash":"invalid"}}}';
  assert.equal(await checkAssetInventory('index', 'objects', { fsModule }), false);
  fsModule.promises.readFile = async () => 'broken-json';
  assert.equal(await checkAssetInventory('index', 'objects', { fsModule }), false);
});

test('unchanged skin uploads share pending requests and successful results, while failures can retry', async () => {
  const cache = createRequestCache({ maxEntries: 1 });
  let calls = 0;
  const upload = async () => { calls++; return 'uploaded'; };
  assert.deepEqual(await Promise.all([cache.run('account:skin', upload), cache.run('account:skin', upload)]), ['uploaded', 'uploaded']);
  await cache.run('account:skin', upload);
  assert.equal(calls, 1);
  await cache.run('other-account:skin', upload);
  await cache.run('account:skin', upload);
  assert.equal(calls, 3);
  await assert.rejects(cache.run('bad-skin', async () => { throw new Error('upload failed'); }), /upload failed/);
  assert.equal(await cache.run('bad-skin', upload), 'uploaded');
  const expired = createRequestCache({ ttl: 0 });
  await expired.run('skin', upload); await expired.run('skin', upload);
  assert.equal(calls, 6);
});

test('startup inventory does not start competing mod mutations and launch prepares runtime in parallel', () => {
  const root = path.join(__dirname, '..');
  const main = readSplitSource(path.join(root, 'src/main.js'));
  const renderer = readSplitSource(path.join(root, 'app.js'));
  const startup = main.slice(main.indexOf('if (hasSingleInstanceLock) {'), main.indexOf("app.on('window-all-closed'"));
  assert.doesNotMatch(startup, /ensureStartupManagedModsCheck/);
  const warmup = renderer.slice(renderer.indexOf('async loadGameData()'), renderer.indexOf('async loadGameDataForCurrentPerformanceMode()'));
  assert.doesNotMatch(warmup, /checkLauncherUpdates/);
  assert.doesNotMatch(warmup, /ensureSectionDataLoaded\('mods'\)/);
  assert.doesNotMatch(warmup, /ensureSectionDataLoaded\('modrinth'\)/);
  const launch = main.slice(main.indexOf('async function launchMinecraftOnce('), main.indexOf('function repairKnownBrokenModConfigs('));
  assert.ok(launch.indexOf('const preparedVersionRequest = measureMinecraftLaunchStage') < launch.indexOf('prepareMinecraftModsForLaunch(selectedVersionId'));
  assert.match(launch, /const preparedOutcome = await preparedVersionRequest/);
  assert.match(launch, /finally \{[\s\S]*await preparedVersionRequest/);
  const modPreflight = main.slice(main.indexOf('async function prepareMinecraftModsForLaunch('), main.indexOf('\nasync function preloadMinecraftLaunch(', main.indexOf('async function prepareMinecraftModsForLaunch(')));
  assert.match(modPreflight, /MODS_ENGINE\.syncManagedModsForVersion/);
  assert.match(modPreflight, /hasVerifiedLaunchPreflight/);
});

for (const preferredCompatible of [true, false]) {
  test(`Java discovery stops at the first compatible runtime (preferred compatible: ${preferredCompatible})`, async () => {
    const vm = require('node:vm');
    const main = readSplitSource(path.join(__dirname, '../src/main.js'));
    const start = main.indexOf('async function getJavaDetails(');
    const end = main.indexOf('\nfunction parseJavaArchitecture(', start);
    let searches = 0;
    const probes = [];
    const getJava = vm.runInNewContext(`(${main.slice(start, end)})`, {
      process: { env: {} }, path,
      fs: { existsSync: () => true },
      minecraftJavaDetailsCache: new Map(),
      collectJavaCandidates: async () => { searches++; return ['bundled-java.exe', 'java21.exe', 'java22.exe']; },
      readJavaVersionOutput: async binary => { probes.push(binary); return `version "${binary === 'bundled-java.exe' && !preferredCompatible ? '1.8' : '21'}"`; },
      parseJavaMajorVersion: value => value.includes('1.8') ? 8 : 21,
      parseJavaArchitecture: () => 64
    });
    const runtime = await getJava('runtime', 21);
    assert.equal(runtime.majorVersion, 21);
    assert.equal(searches, 1);
    assert.deepEqual(probes, preferredCompatible ? ['bundled-java.exe'] : ['bundled-java.exe', 'java21.exe']);
  });
}

test('startup heap defaults are removed from string and structured JVM arguments', () => {
  const vm = require('node:vm');
  const main = readSplitSource(path.join(__dirname, '../src/main.js'));
  const start = main.indexOf('function stripSlowStartupJvmDefaults(');
  const end = main.indexOf('\nfunction collectJvmArgumentValues(', start);
  const strip = vm.runInNewContext(`(${main.slice(start, end)})`);
  const rules = [{ action: 'allow' }];
  const result = strip([
    '-Xms2G',
    { value: '-XX:+AlwaysPreTouch', rules },
    { value: ['-XX:+AlwaysPreTouch', '-Xmx4G'], rules },
    { value: '-XX:+UseZGC', rules }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), [
    { value: ['-Xmx4G'], rules },
    { value: '-XX:+UseZGC', rules }
  ]);
});

test('missing runtime files prepare concurrently and failed preparation drains all writes', async () => {
  const vm = require('node:vm');
  const main = readSplitSource(path.join(__dirname, '../src/main.js'));
  const start = main.indexOf('async function prepareVersionOnce(');
  const end = main.indexOf('\nfunction getExistingLoggingConfigurationPath', start);
  const pending = [];
  const task = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
  const prepare = vm.runInNewContext(`(${main.slice(start, end)})`, {
    path, DEFAULT_MINECRAFT_DIR: '/minecraft',
    mergeInheritedVersion: async data => data, sanitizeVersionData: data => data,
    ensureDir() {}, readLocalVersion: () => ({}), isPreparedVersionReusable: async () => false,
    prepareLoggingConfiguration: task, ensureVersionJarFiles: task, installLibraries: task, downloadAssets: task
  });
  const request = prepare('version', {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 4);
  let settled = false;
  const outcome = request.then(() => { settled = true; }, error => { settled = true; return error; });
  pending[0].reject(new Error('download failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'other writes finish before repair can retry');
  pending.slice(1).forEach(task => task.resolve());
  assert.equal((await outcome).message, 'download failed');
});
