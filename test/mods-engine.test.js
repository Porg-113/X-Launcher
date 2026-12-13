const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const createModsEngine = require('../src/core/mods-engine');

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const [name, content] of entries) {
    const nameBuffer = Buffer.from(name);
    const dataBuffer = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 10);
    local.writeUInt32LE(zlib.crc32(dataBuffer), 14);
    local.writeUInt32LE(dataBuffer.length, 18);
    local.writeUInt32LE(dataBuffer.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuffer, dataBuffer);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(zlib.crc32(dataBuffer), 16);
    central.writeUInt32LE(dataBuffer.length, 20);
    central.writeUInt32LE(dataBuffer.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + dataBuffer.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function writeFabricJar(filePath, modId, version = '1.0.0', depends = {}, metadata = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, createStoredZip([
    ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: modId, version, depends, ...metadata })]
  ]));
}

function repairFetchFixture(projects, minecraftVersion) {
  const downloads = new Map();
  const versionLists = new Map();
  for (const [projectId, builds] of Object.entries(projects)) {
    versionLists.set(projectId, builds.map((build, index) => {
      const payload = createStoredZip([['fabric.mod.json', JSON.stringify(build.manifest)], ...(build.entries || [])]);
      const url = `https://fixtures.test/${projectId}/${build.id}.jar`;
      downloads.set(url, payload);
      return { id: build.id, project_id: projectId, version_number: build.manifest.version,
        version_type: build.versionType || 'release', loaders: build.loaders || ['fabric'], game_versions: build.gameVersions || [minecraftVersion],
        date_published: new Date(Date.UTC(2026, 0, 31 - index)).toISOString(), dependencies: [],
        files: [{ filename: `${projectId}-${build.id}.jar`, primary: true, url,
          hashes: { sha1: crypto.createHash('sha1').update(payload).digest('hex') } }] };
    }));
  }
  return async url => {
    const value = String(url);
    if (downloads.has(value)) return { ok: true, arrayBuffer: async () => downloads.get(value) };
    const match = new URL(value).pathname.match(/^\/v2\/project\/([^/]+)(\/version)?$/);
    if (match && versionLists.has(match[1])) return { ok: true, json: async () => match[2]
      ? versionLists.get(match[1]) : { id: match[1], slug: match[1], title: match[1], project_type: 'mod' } };
    throw new Error(`Unexpected fixture URL: ${value}`);
  };
}

test('bulk update count keeps mods pending when their newer builds are incompatible or missing', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-update-count-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { modsDir: path.join(root, 'mods'), disabledModsDir: path.join(root, 'disabled'),
    libraryDir: path.join(root, 'library'), stateFile: path.join(root, 'state.json'),
    minecraftVersion: '26.4', versionId: 'fabric-loader-0.20.1-26.4', loader: 'fabric', loaderVersion: '0.20.1' };
  const update = (id, version = '2.0.0', gameVersions = ['26.4']) => ({
    id: `${id}-${version}`, manifest: { id, version }, gameVersions
  });
  const ids = ['first', 'second', 'current', 'newer-local', 'wrong-game', 'wrong-loader', 'waiting', 'recover', 'manual', 'bundled'];
  const autoDisabledProjects = ['waiting', 'recover'];
  const projects = {};
  const files = [];
  for (const id of ids) {
    const versionNumber = id === 'current' ? '2.0.0' : (id === 'newer-local' ? '3.0.0' : '1.0.0');
    const active = id !== 'manual' && !autoDisabledProjects.includes(id);
    const gameVersion = autoDisabledProjects.includes(id) ? '26.3' : '26.4';
    const targetPath = path.join(active ? context.modsDir : context.disabledModsDir, `${id}.jar`);
    writeFabricJar(targetPath, id, versionNumber, { minecraft: gameVersion });
    projects[id] = { projectId: id, bundled: id === 'bundled', versions: { [gameVersion]: {
      versionId: `${id}-${versionNumber}`, versionNumber, libraryPath: targetPath, fileName: `${id}.jar`
    } } };
    if (active) files.push({ projectId: id, targetPath, minecraftVersion: gameVersion });
  }
  fs.writeFileSync(context.stateFile, JSON.stringify({
    projects, disabledProjects: ['manual'], autoDisabledProjects, activeSync: { minecraftVersion: '26.4', files }
  }));
  const builds = Object.fromEntries(ids.map(id => [id, [update(id)]]));
  builds.first.unshift(update('first', '3.0.0', ['26.5']));
  builds['wrong-game'] = [update('wrong-game', '2.0.0', ['26.5'])];
  builds['wrong-loader'][0].loaders = ['forge'];
  builds.waiting = [];
  const fixture = repairFetchFixture(builds, '26.4');
  const requests = [];
  const engine = createModsEngine({ configDir: root, getActiveModContext: () => context,
    fetchImpl: url => { requests.push(String(url)); return fixture(url); }, logger: { info() {}, warn() {}, error() {} } });
  const { pendingCount, candidates } = await engine.getManagedModUpdateStatus(context);
  assert.equal(pendingCount, 6);
  assert.deepEqual(candidates.sort((a, b) => a.projectId.localeCompare(b.projectId)), [
    { projectId: 'first', versionId: 'first-2.0.0' },
    { projectId: 'recover', versionId: 'recover-2.0.0' },
    { projectId: 'second', versionId: 'second-2.0.0' }
  ]);
  assert.ok(!requests.some(url => /\/(manual|bundled)\//u.test(url)));

  const updateCandidates = new Map(candidates.map(candidate => [candidate.projectId, candidate]));
  const result = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    refreshAll: true,
    refreshDisabledProjects: true,
    preserveManualDisables: true,
    onlyProjects: new Set(updateCandidates.keys()),
    updateCandidates
  });
  assert.ok(!result.blocked, result.blockedReason);
  assert.deepEqual(await engine.getManagedModUpdateStatus(context), { pendingCount: 4, candidates: [] });
  const saved = JSON.parse(fs.readFileSync(context.stateFile, 'utf8'));
  assert.equal(saved.projects.first.versions['26.4'].versionId, 'first-2.0.0');
  assert.equal(saved.projects.second.versions['26.4'].versionId, 'second-2.0.0');
  assert.deepEqual(saved.autoDisabledProjects, ['waiting']);
  assert.ok(fs.existsSync(path.join(context.disabledModsDir, 'manual.jar')));
});

test('a mod operation reserves only its profile and releases it after failure', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-mod-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = { packId: 'first', modsDir: path.join(root, 'first') };
  const second = { packId: 'second', modsDir: path.join(root, 'second') };
  const events = [];
  const engine = createModsEngine({ configDir: root, fetchImpl: () => assert.fail('Unexpected network request'),
    onOperationProfilesChanged: ids => events.push(ids) });
  let complete;
  const operation = engine.runOperation('ModInstallation', first, () => new Promise((resolve, reject) => { complete = reject; }));
  assert.match(engine.getOperationConflict(first), /ModInstallation/u);
  assert.equal(engine.getOperationConflict(second), '');
  await engine.runOperation('ProfileInstallation', second, async () => {
    assert.deepEqual(engine.getOperationProfiles(), ['first', 'second']);
  });
  complete(new Error('failed'));
  await assert.rejects(operation, /failed/u);
  assert.deepEqual(events, [['first'], ['first', 'second'], ['first'], []]);
});

test('disabled mods can be rescanned without a previous availability result', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compatible-button-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { modsDir: path.join(root, 'mods'), disabledModsDir: path.join(root, 'disabled'),
    libraryDir: path.join(root, 'library'), stateFile: path.join(root, 'state.json'),
    versionId: 'fabric-loader-0.20.1-26.4', minecraftVersion: '26.4', loader: 'fabric', loaderVersion: '0.20.1' };
  const oldPath = id => path.join(context.disabledModsDir, `${id}-old.jar`);
  const projectIds = ['manual', 'automatic', 'missing'];
  for (const id of [...projectIds, 'x-client-performance']) writeFabricJar(oldPath(id), id, '1.0.0', { minecraft: '26.3' });
  fs.writeFileSync(context.stateFile, JSON.stringify({
    projects: Object.fromEntries(projectIds.map(id => [id, { projectId: id, versions: {
      '26.3': { fileName: path.basename(oldPath(id)), libraryPath: oldPath(id), sha1: crypto.createHash('sha1').update(fs.readFileSync(oldPath(id))).digest('hex') }
    } }])),
    disabledProjects: ['manual'], autoDisabledProjects: ['automatic', 'missing']
  }));
  const newBuild = id => ({ id: 'new', manifest: { id, version: '2.0.0', depends: { minecraft: '26.4' } } });
  const fixture = repairFetchFixture({ manual: [newBuild('manual')], automatic: [newBuild('automatic')], missing: [newBuild('missing')] }, '26.4');
  let published = false;
  const requests = [];
  const engine = createModsEngine({ configDir: root, getActiveModContext: () => context,
    fetchImpl: async url => {
      requests.push(String(url));
      if (String(url).endsWith('/project/missing/version') && !published) return { ok: true, json: async () => [] };
      return fixture(url);
    }, logger: { info() {}, warn() {}, error() {} } });
  assert.equal((await engine.installCompatibleModVersion('project:missing')).installed, false);
  assert.ok(fs.existsSync(oldPath('missing')));
  assert.equal((await engine.installCompatibleModVersion('project:manual')).installed, true);
  assert.ok(fs.existsSync(path.join(context.disabledModsDir, 'manual-new.jar')));
  assert.ok(!fs.existsSync(oldPath('manual')));
  assert.equal((await engine.installCompatibleModVersion('project:automatic')).installed, true);
  assert.ok(fs.existsSync(path.join(context.modsDir, 'automatic-new.jar')));
  assert.ok(!fs.existsSync(oldPath('automatic')));
  const before = requests.length;
  assert.equal((await engine.installCompatibleModVersion(`file:${oldPath('x-client-performance')}`)).success, false);
  assert.equal(requests.length, before);
  const state = JSON.parse(fs.readFileSync(context.stateFile, 'utf8'));
  assert.deepEqual(state.disabledProjects, ['manual']);
  assert.deepEqual(state.autoDisabledProjects, ['missing']);
  published = true;
  assert.equal((await engine.installCompatibleModVersion('project:missing')).installed, true);
  assert.equal(requests.filter(url => url.endsWith('/project/missing/version')).length, 2);
});

test('launch preflight replaces an official class tweaker with the verified intermediary build', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fabric-class-tweaker-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const minecraftVersion = '1.21.11';
  const context = { modsDir: path.join(root, 'mods'), libraryDir: path.join(root, 'library'),
    stateFile: path.join(root, 'state.json'), versionId: `fabric-loader-0.20.1-${minecraftVersion}`,
    minecraftVersion, loader: 'fabric', loaderVersion: '0.20.1' };
  const id = 'entity_model_features';
  const manifest = { schemaVersion: 1, id, version: '3.3.16', description: 'Models\tfor Minecraft',
    depends: { minecraft: '*' }, accessWidener: 'emf.aw' };
  const widener = namespace => ['emf.aw', `accessWidener\tv2\t${namespace}\n`];
  const active = path.join(context.modsDir, 'emf-26.4.jar');
  fs.mkdirSync(context.modsDir);
  fs.writeFileSync(active, createStoredZip([
    ['fabric.mod.json', JSON.stringify(manifest).replace('\\t', '\t')], widener('official')
  ]));
  fs.writeFileSync(context.stateFile, JSON.stringify({
    projects: { emf: { projectId: 'emf', versions: { [minecraftVersion]: {
      versionId: 'incorrect', libraryPath: active, fileName: path.basename(active), gameVersions: ['26.4']
    } } } },
    activeSync: { minecraftVersion, files: [{ projectId: 'emf', targetPath: active, minecraftVersion }] }
  }));
  const fetchImpl = repairFetchFixture({ emf: [
    { id: 'mislabelled', manifest, entries: [widener('official')] },
    { id: 'verified', manifest, entries: [widener('intermediary')] }
  ] }, minecraftVersion);
  const engine = createModsEngine({ configDir: root, getActiveModContext: () => context, fetchImpl,
    knownFabricModProjectIds: { [id]: 'emf' }, logger: { info() {}, warn() {}, error() {} } });
  const result = await engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true });
  assert.ok(!result.blocked, result.blockedReason);
  assert.equal(fs.existsSync(active), false);
  assert.deepEqual(fs.readdirSync(context.modsDir).filter(name => name.endsWith('.jar')), ['emf-verified.jar']);
  assert.equal(JSON.parse(fs.readFileSync(context.stateFile, 'utf8')).projects.emf.versions[minecraftVersion].versionId, 'verified');
});

test('a renamed local disabled JAR can use a fresh Modrinth fingerprint lookup and remain disabled', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compatible-local-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { modsDir: path.join(root, 'mods'), disabledModsDir: path.join(root, 'disabled'),
    stateFile: path.join(root, 'state.json'), versionId: 'fabric-loader-0.20.1-26.4', minecraftVersion: '26.4', loader: 'fabric' };
  const original = path.join(context.disabledModsDir, 'renamed.jar');
  writeFabricJar(original, 'imported', '1.0.0', { minecraft: '26.3' });
  const fixture = repairFetchFixture({ importedProject: [{ id: 'new', manifest: { id: 'imported', version: '2.0.0', depends: { minecraft: '26.4' } } }] }, '26.4');
  const engine = createModsEngine({ configDir: root, getActiveModContext: () => context,
    fetchImpl: async url => String(url).includes('/version_file/')
      ? { ok: true, json: async () => ({ project_id: 'importedProject' }) } : fixture(url),
    logger: { info() {}, warn() {}, error() {} } });
  const result = await engine.installCompatibleModVersion(`file:${original}`);
  assert.equal(result.installed, true, result.error);
  assert.ok(!fs.existsSync(original));
  assert.ok(fs.existsSync(path.join(context.disabledModsDir, 'importedProject-new.jar')));
  assert.deepEqual(JSON.parse(fs.readFileSync(context.stateFile, 'utf8')).disabledProjects, ['importedProject']);
});

test('cached version change picks a compatible Fabric loader and isolates only incompatible mods without network I/O', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cached-version-change-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { type: 'pack', packId: 'example', modsDir: path.join(root, 'mods'),
    disabledModsDir: path.join(root, 'disabled'), libraryDir: path.join(root, 'library'), stateFile: path.join(root, 'state.json'),
    versionId: 'fabric-loader-0.20.1-26.4', minecraftVersion: '26.4', loader: 'fabric', loaderVersion: '0.20.1' };
  const jar = name => path.join(context.modsDir, `${name}.jar`);
  const cached = path.join(context.libraryDir, 'base.jar');
  const manuallyDisabled = path.join(context.disabledModsDir, 'manual.jar');
  writeFabricJar(jar('base-old'), 'base', '1.0.0', { minecraft: '26.3' });
  writeFabricJar(cached, 'base', '2.0.0', { minecraft: '26.4', fabricloader: '>=0.20.1 <0.21.0' });
  writeFabricJar(jar('integration'), 'integration', '1.0.0', { base: '>=2.0.0' });
  writeFabricJar(jar('incompatible'), 'incompatible', '1.0.0', {}, { breaks: { base: '*' } });
  writeFabricJar(jar('dependent'), 'dependent', '1.0.0', { incompatible: '*' });
  writeFabricJar(jar('missing-library'), 'missing-library', '1.0.0', { absent_dependency: '*' });
  writeFabricJar(manuallyDisabled, 'manual', '1.0.0', { minecraft: '26.4' });
  writeFabricJar(path.join(context.disabledModsDir, 'returning.jar'), 'returning', '1.0.0', { minecraft: '26.4' });
  fs.writeFileSync(context.stateFile, JSON.stringify({
    manualUpdateVersionId: context.versionId,
    disabledFileReasons: { 'returning.jar': { automated: true, source: 'version-change', minecraftVersion: '26.4' } },
    projects: {
      base: { projectId: 'base', versions: { '26.4': { libraryPath: cached, fileName: 'base.jar' } } },
      manual: { projectId: 'manual', versions: { '26.4': { libraryPath: manuallyDisabled, fileName: 'manual.jar' } } }
    },
    disabledProjects: ['manual'],
    activeSync: { minecraftVersion: '26.3', files: [{ projectId: 'base', targetPath: jar('base-old'), fileName: 'base-old.jar', minecraftVersion: '26.3' }] }
  }));
  let requests = 0;
  const engine = createModsEngine({ configDir: root, getActiveModContext: () => context,
    fetchImpl: async () => { requests++; throw new Error('Network I/O during local migration'); } });
  assert.equal(engine.chooseVersionChangeLoader(context, ['0.20.1', '0.21.0']), '0.20.1');
  assert.equal(engine.hasDeferredVersionChange(context), true);
  const result = await engine.applyCachedVersionChange(context);
  assert.equal(engine.hasDeferredVersionChange(context), false);
  assert.deepEqual(fs.readdirSync(context.modsDir).filter(name => name.endsWith('.jar')).sort(), ['base.jar', 'integration.jar', 'returning.jar']);
  assert.equal(fs.existsSync(manuallyDisabled), true);
  assert.ok(result.candidates.some(candidate => candidate.projectId === 'absent_dependency'));
  assert.ok(!result.candidates.some(candidate => candidate.projectId === 'manual'));
  assert.equal(requests, 0);
});

test('version change downloads prepare replacements separately and apply them without touching manually disabled mods', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'background-version-change-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const context = { modsDir: path.join(root, 'mods'), disabledModsDir: path.join(root, 'disabled'),
    libraryDir: path.join(root, 'library'), stateFile: path.join(root, 'state.json'),
    versionId: 'fabric-loader-0.20.1-26.4', minecraftVersion: '26.4', loader: 'fabric', loaderVersion: '0.20.1' };
  const oldJar = path.join(context.modsDir, 'example-old.jar');
  const disabledJar = path.join(context.disabledModsDir, 'manual.jar');
  writeFabricJar(oldJar, 'example', '1.0.0', { minecraft: '26.3' });
  writeFabricJar(disabledJar, 'manual', '1.0.0', { minecraft: '26.3' });
  fs.writeFileSync(context.stateFile, JSON.stringify({
    projects: { example: { projectId: 'example', versions: {} }, manual: { projectId: 'manual', versions: {} } },
    disabledProjects: ['manual'],
    activeSync: { minecraftVersion: '26.3', files: [{ projectId: 'example', targetPath: oldJar, minecraftVersion: '26.3' }] }
  }));
  const fetchImpl = repairFetchFixture({ example: [{ id: 'new', manifest: {
    id: 'example', version: '2.0.0', depends: { minecraft: '26.4' }
  } }] }, '26.4');
  const engine = createModsEngine({ configDir: root, getActiveModContext: () => context, fetchImpl,
    logger: { info() {}, warn() {}, error() {} } });
  const { candidates } = await engine.applyCachedVersionChange(context);
  assert.deepEqual(candidates.map(candidate => candidate.projectId), ['example']);
  const pending = await engine.downloadVersionChangeMods(context, candidates, () => true);
  assert.equal(pending.length, 1);
  assert.deepEqual(fs.readdirSync(context.modsDir).filter(name => name.endsWith('.jar')), []);
  await engine.applyCachedVersionChange(context, { downloads: pending });
  assert.deepEqual(fs.readdirSync(context.modsDir).filter(name => name.endsWith('.jar')), ['example-new.jar']);
  assert.equal(fs.existsSync(disabledJar), true);
});

test('installModrinthMod installs a Fabric-compatible mod into the mods folder', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'mods-library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const targetFile = path.join(libraryDir, 'abc', 'version-1', 'test-mod.jar');

  const payload = Buffer.from('test-jar-payload');
  const expectedSha1 = crypto.createHash('sha1').update(payload).digest('hex');

  const fetchImpl = async (url, options = {}) => {
    if (String(url).includes('/project/abc')) {
      if (String(url).includes('/version')) {
        return {
          ok: true,
          json: async () => [
            {
              id: 'version-1',
              name: '1.0.0',
              version_number: '1.0.0',
              version_type: 'release',
              loaders: ['fabric'],
              game_versions: ['1.20.1'],
              files: [
                {
                  filename: 'test-mod.jar',
                  primary: true,
                  url: 'https://example.com/test.jar',
                  hashes: { sha1: expectedSha1 }
                }
              ],
              dependencies: []
            }
          ]
        };
      }
      return {
        ok: true,
        json: async () => ({
          id: 'abc',
          title: 'Test Mod',
          slug: 'test-mod',
          description: 'A test mod',
          icon_url: '',
          project_type: 'mod'
        })
      };
    }

    if (String(url).includes('https://example.com/test.jar')) {
      return {
        ok: true,
        arrayBuffer: async () => payload
      };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const engine = createModsEngine({
    fetchImpl,
    configDir: tempDir,
    getActiveModContext: () => ({
      versionId: 'profile-1',
      modsDir,
      libraryDir,
      minecraftVersion: '1.20.1',
      stateFile
    }),
    getModrinthInstallContext: () => ({
      versionId: 'profile-1',
      modsDir,
      libraryDir,
      minecraftVersion: '1.20.1',
      stateFile,
      type: 'profile',
      name: 'Test Profile'
    }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const result = await engine.installModrinthMod({ projectId: 'abc' });
  assert.equal(result.success, true);
  assert.equal(fs.existsSync(targetFile), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'test-mod.jar')), true);
  const mods = await engine.getInstalledMods('profile-1');
  assert.ok(mods.some((entry) => entry.projectId === 'abc' && entry.managed));
});

test('installModrinthMod rejects Fabric builds that do not declare the selected Minecraft version', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');

  const fetchImpl = async (url) => {
    if (String(url).includes('/project/abc/version')) {
      return {
        ok: true,
        json: async () => [{
          id: 'wrong-version',
          name: '1.0.0',
          version_number: '1.0.0',
          version_type: 'release',
          loaders: ['fabric'],
          game_versions: ['1.19.4'],
          files: [{ filename: 'test-mod.jar', primary: true, url: 'https://example.com/test.jar', hashes: {} }],
          dependencies: []
        }]
      };
    }
    if (String(url).includes('/project/abc')) {
      return {
        ok: true,
        json: async () => ({ id: 'abc', title: 'Test Mod', slug: 'test-mod', project_type: 'mod' })
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const engine = createModsEngine({
    fetchImpl,
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const result = await engine.installModrinthMod({ projectId: 'abc' });
  assert.equal(result.success, false);
  assert.equal(fs.existsSync(path.join(modsDir, 'test-mod.jar')), false);
});

test('installModrinthMod skips a falsely tagged JAR and installs the internally compatible candidate', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-internal-compatibility-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const badPayload = createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'silicon',
    version: 'bad',
    depends: { minecraft: '>=1.21 <=1.21.11' }
  })]]);
  const goodPayload = createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'silicon',
    version: 'good',
    depends: { minecraft: '>=26.3-rc.3' }
  })]]);
  const context = { versionId: 'fabric-26.3', minecraftVersion: '26.3', modsDir, libraryDir, stateFile, loader: 'fabric' };
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getModrinthInstallContext: () => ({ ...context, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    getModrinthTargetChangeWarning: () => '',
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes('/project/silicon/version')) {
        return { ok: true, json: async () => [
          {
            id: 'bad', version_number: '2.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['26.3'], date_published: '2026-09-20T00:00:00Z',
            files: [{ filename: 'silicon-bad.jar', primary: true, url: 'https://example.com/silicon-bad.jar', hashes: { sha1: crypto.createHash('sha1').update(badPayload).digest('hex') } }], dependencies: []
          },
          {
            id: 'good', version_number: '1.9.0', version_type: 'release', loaders: ['fabric'], game_versions: ['26.3'], date_published: '2026-09-19T00:00:00Z',
            files: [{ filename: 'silicon-good.jar', primary: true, url: 'https://example.com/silicon-good.jar', hashes: { sha1: crypto.createHash('sha1').update(goodPayload).digest('hex') } }], dependencies: []
          }
        ] };
      }
      if (value.includes('/project/silicon')) return { ok: true, json: async () => ({ id: 'silicon', slug: 'silicon', title: 'Silicon', project_type: 'mod' }) };
      if (value.includes('silicon-bad.jar')) return { ok: true, arrayBuffer: async () => badPayload };
      if (value.includes('silicon-good.jar')) return { ok: true, arrayBuffer: async () => goodPayload };
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  const result = await engine.installModrinthMod({ projectId: 'silicon', slug: 'silicon', projectType: 'mod' });
  assert.equal(result.success, true, result.error || 'Silicon installation failed');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.projects.silicon.versions['26.3'].versionId, 'good');
  assert.equal(fs.existsSync(path.join(modsDir, 'silicon-good.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'silicon-bad.jar')), false);
});

test('syncManagedModsForVersion installs required managed Modrinth projects', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'mods-library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const payload = Buffer.from('required-jar-payload');
  const expectedSha1 = crypto.createHash('sha1').update(payload).digest('hex');

  const fetchImpl = async (url) => {
    if (String(url).includes('/project/required/version')) {
      return {
        ok: true,
        json: async () => [{
          id: 'required-version',
          name: '1.0.0',
          version_number: '1.0.0',
          version_type: 'release',
          loaders: ['fabric'],
          game_versions: ['1.20.1'],
          files: [{ filename: 'required.jar', primary: true, url: 'https://example.com/required.jar', hashes: { sha1: expectedSha1 } }],
          dependencies: []
        }]
      };
    }
    if (String(url).includes('/project/required')) {
      return {
        ok: true,
        json: async () => ({ id: 'required', title: 'Required Mod', slug: 'required', project_type: 'mod' })
      };
    }
    if (String(url).includes('https://example.com/required.jar')) {
      return { ok: true, arrayBuffer: async () => payload };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const engine = createModsEngine({
    fetchImpl,
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => [],
    requiredManagedProjectIds: ['required']
  });

  const result = await engine.syncManagedModsForVersion('profile-1');
  assert.equal(result.synced, 1);
  assert.equal(fs.existsSync(path.join(modsDir, 'required.jar')), true);
  const mods = await engine.getInstalledMods('profile-1');
  assert.ok(mods.some((entry) => entry.projectId === 'required' && entry.managed && entry.enabled));
});

test('custom profiles require only Fabric API and show it in the Mods tab', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-profile-fabric-api-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const fabricApiProjectId = 'fabric-api-project';
  const payload = createStoredZip([
    ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'fabric-api', version: '1.0.0' })]
  ]);
  const sha1 = crypto.createHash('sha1').update(payload).digest('hex');
  const requestedProjects = [];
  const context = {
    type: 'pack',
    versionId: 'fabric-loader-1.0.0-1.20.1',
    minecraftVersion: '1.20.1',
    loader: 'fabric',
    modsDir,
    libraryDir,
    stateFile
  };
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    fabricApiProjectId,
    requiredManagedProjectIds: [fabricApiProjectId, 'standard-only-project'],
    hiddenProjectIds: [fabricApiProjectId, 'standard-only-project'],
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes('/project/standard-only-project')) {
        requestedProjects.push('standard-only-project');
        throw new Error('Standard-only project must not be fetched for a custom profile.');
      }
      if (value.includes(`/project/${fabricApiProjectId}/version`)) {
        requestedProjects.push(fabricApiProjectId);
        return { ok: true, json: async () => [{
          id: 'fabric-api-version', version_number: '1.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['1.20.1'],
          files: [{ filename: 'fabric-api.jar', primary: true, url: 'https://example.com/fabric-api.jar', hashes: { sha1 } }], dependencies: []
        }] };
      }
      if (value.includes(`/project/${fabricApiProjectId}`)) {
        return { ok: true, json: async () => ({ id: fabricApiProjectId, title: 'Fabric API', slug: 'fabric-api', project_type: 'mod' }) };
      }
      if (value.includes('fabric-api.jar')) return { ok: true, arrayBuffer: async () => payload };
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, { modContext: context });
  const mods = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  const fabricApi = mods.find((entry) => entry.projectId === fabricApiProjectId);
  assert.equal(result.synced, 1);
  assert.deepEqual(requestedProjects, [fabricApiProjectId]);
  assert.ok(fabricApi);
  assert.equal(fabricApi.isProtected, true);
  assert.equal(fabricApi.hiddenInModsTab, false);
  assert.equal(mods.some((entry) => entry.projectId === 'standard-only-project'), false);
});

test('custom profiles with all standard mods track and retry every missing standard project', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-profile-all-standard-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const fabricApiProjectId = 'fabric-api-project';
  const standardProjectId = 'standard-project';
  const projectMetadata = new Map([
    [fabricApiProjectId, { title: 'Fabric API', slug: 'fabric-api' }],
    [standardProjectId, { title: 'Standard Performance Mod', slug: 'standard-mod' }]
  ]);
  const context = {
    type: 'pack',
    installStandardMods: true,
    versionId: 'fabric-loader-1.0.0-1.20.1',
    minecraftVersion: '1.20.1',
    loader: 'fabric',
    modsDir,
    libraryDir,
    stateFile
  };
  const payloads = new Map([
    [fabricApiProjectId, createStoredZip([
      ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'fabric-api', version: '1.0.0' })]
    ])],
    [standardProjectId, createStoredZip([
      ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'standard-project', version: '1.0.0' })]
    ])]
  ]);
  let standardPublished = false;
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    fabricApiProjectId,
    requiredManagedProjectIds: [fabricApiProjectId, standardProjectId],
    hiddenProjectIds: [fabricApiProjectId, standardProjectId],
    fetchImpl: async (url) => {
      const value = String(url);
      const projectId = value.includes(standardProjectId) ? standardProjectId : fabricApiProjectId;
      if (value.includes(`/project/${projectId}/version`)) {
        if (projectId === standardProjectId && !standardPublished) {
          return { ok: true, json: async () => [] };
        }
        const payload = payloads.get(projectId);
        const sha1 = crypto.createHash('sha1').update(payload).digest('hex');
        return { ok: true, json: async () => [{
          id: `${projectId}-version`, version_number: '1.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['1.20.1'],
          files: [{ filename: `${projectId}-fabric-1.20.1-build.123.jar`, primary: true, url: `https://example.com/${projectId}.jar`, hashes: { sha1 } }], dependencies: []
        }] };
      }
      if (value.includes(`/project/${projectId}`)) {
        const metadata = projectMetadata.get(projectId);
        return { ok: true, json: async () => ({ id: projectId, title: metadata.title, slug: metadata.slug, project_type: 'mod' }) };
      }
      if (value.includes(`/${projectId}.jar`)) {
        return { ok: true, arrayBuffer: async () => payloads.get(projectId) };
      }
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  const initialResult = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    allowUnavailableMods: true
  });
  assert.equal(fs.existsSync(path.join(modsDir, 'fabric-api.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, `${fabricApiProjectId}-fabric-1.20.1-build.123.jar`)), false);
  const initialMods = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  assert.equal(initialMods.find((entry) => entry.projectId === fabricApiProjectId)?.name, 'Fabric API');
  assert.equal(initialMods.find((entry) => entry.projectId === fabricApiProjectId)?.hiddenInModsTab, true);
  assert.deepEqual(initialResult.pendingStandardMods.map((entry) => entry.projectId), [standardProjectId]);

  standardPublished = true;
  const retryResult = await engine.retryPendingStandardMods(context.versionId, { modContext: context });
  assert.equal(retryResult.checked, 1);
  assert.equal(retryResult.installed, 1);
  assert.equal(fs.existsSync(path.join(modsDir, 'standard-mod.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, `${standardProjectId}-fabric-1.20.1-build.123.jar`)), false);
  const installedMods = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  assert.deepEqual(
    installedMods.map((entry) => ({ name: entry.name, hidden: entry.hiddenInModsTab })),
    [
      { name: 'Fabric API', hidden: true },
      { name: 'Standard Performance Mod', hidden: true }
    ]
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).pendingStandardMods, []);
});

test('syncManagedModsForVersion resolves one shared Sodium version for Iris and Voxy manifests', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-shared-dependency-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'mods-library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  writeFabricJar(path.join(modsDir, 'iris.jar'), 'iris', '1.11.2+mc26.2', { sodium: '0.9.x' });
  writeFabricJar(path.join(modsDir, 'voxy.jar'), 'voxy', '0.2.19-beta', { sodium: '>=0.9.1 <0.9.2' });
  writeFabricJar(path.join(modsDir, 'sodium-0.9.2.jar'), 'sodium', '0.9.2');

  const sodiumPayloads = new Map([
    ['sodium-0.9.1.jar', createStoredZip([['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'sodium', version: '0.9.1' })]])],
    ['sodium-0.9.2.jar', createStoredZip([['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'sodium', version: '0.9.2' })]])]
  ]);
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.includes('/project/sodium/version')) {
      return { ok: true, json: async () => [
        { id: 'sodium-0.9.2', version_number: '0.9.2', version_type: 'release', loaders: ['fabric'], game_versions: ['26.2'], files: [{ filename: 'sodium-0.9.2.jar', primary: true, url: 'https://example.com/sodium-0.9.2.jar', hashes: {} }], dependencies: [] },
        { id: 'sodium-0.9.1', version_number: '0.9.1', version_type: 'release', loaders: ['fabric'], game_versions: ['26.2'], files: [{ filename: 'sodium-0.9.1.jar', primary: true, url: 'https://example.com/sodium-0.9.1.jar', hashes: {} }], dependencies: [] }
      ] };
    }
    if (value.includes('/project/sodium')) {
      return { ok: true, json: async () => ({ id: 'sodium', title: 'Sodium', slug: 'sodium', project_type: 'mod' }) };
    }
    for (const [fileName, payload] of sodiumPayloads) {
      if (value.includes(fileName)) return { ok: true, arrayBuffer: async () => payload };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  const context = { versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '26.2', loader: 'fabric', loaderVersion: '0.16.10', stateFile };
  const engine = createModsEngine({
    fetchImpl,
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true });
  assert.equal(result.blocked, false, JSON.stringify(result));
  assert.equal(fs.existsSync(path.join(modsDir, 'sodium-0.9.1.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'sodium-0.9.2.jar')), false);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.projects.sodium.versions['26.2'].versionNumber, '0.9.1');
});

test('launch preflight preserves the voice-chat addon when replacement cannot be downloaded', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-voice-chat-conflict-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const addonPath = path.join(modsDir, 'voicechat-names.jar');
  const voiceChatPath = path.join(modsDir, 'simple-voice-chat.jar');
  writeFabricJar(addonPath, 'voicechat-names', '1.0.0');
  writeFabricJar(voiceChatPath, 'voicechat', '2.6.0');
  const context = { versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '26.2', stateFile };
  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  await assert.rejects(engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true }),
    { code: 'MOD_RESOLUTION_BLOCKED' });
  assert.equal(fs.existsSync(addonPath), true);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-disabled-mods', 'voicechat-names.jar')), false);
  assert.equal(fs.existsSync(voiceChatPath), true);
});

test('launch preflight preserves incompatible local mods when replacement fails', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-local-compatibility-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const incompatiblePath = path.join(modsDir, 'old-mod.jar');
  const compatiblePath = path.join(modsDir, 'current-mod.jar');
  writeFabricJar(incompatiblePath, 'old_mod', '1.0.0', { minecraft: '<1.20' });
  writeFabricJar(compatiblePath, 'current_mod', '1.0.0', { minecraft: '>=1.20' });
  const context = { versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile };
  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  const original = fs.readFileSync(incompatiblePath);
  await assert.rejects(engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true }),
    { code: 'MOD_RESOLUTION_BLOCKED' });
  assert.deepEqual(fs.readFileSync(incompatiblePath), original);
  assert.equal(fs.existsSync(incompatiblePath), true);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-disabled-mods', 'old-mod.jar')), false);
  assert.equal(fs.existsSync(compatiblePath), true);
});

for (const endVersion of ['1.0.16-fabric+mc26.3', '1.1.1-fabric+mc26.3']) {
  test(`launch preflight repairs Cookery/End and Silicon conflicts with End ${endVersion}`, async t => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-fabric-conflicts-'));
    t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
    const modsDir = path.join(tempDir, 'mods');
    writeFabricJar(path.join(modsDir, 'cookery.jar'), 'kaleidoscope_cookery', '1.6.0.9-fabric+mc26.3',
      { minecraft: '26.3' }, { breaks: { kaleidoscope_end: ['<=1.1.0'] } });
    writeFabricJar(path.join(modsDir, 'end.jar'), 'kaleidoscope_end', endVersion, { minecraft: '26.3' });
    writeFabricJar(path.join(modsDir, 'silicon.jar'), 'silicon', '1.0.2+1.21.x-26.3', { minecraft: '26.2' });
    // File ordering deliberately puts the dependent before the broken provider.
    writeFabricJar(path.join(modsDir, 'a-dependent.jar'), 'dependent', '1.0.0', { kaleidoscope_cookery: '*' });
    const context = { versionId: 'fabric-26.3', minecraftVersion: '26.3', modsDir,
      libraryDir: path.join(tempDir, 'library'), stateFile: path.join(tempDir, 'mods-state.json') };
    const engine = createModsEngine({ configDir: tempDir,
      getActiveModContext: () => context, getEffectiveSelectedVersionId: () => context.versionId,
      knownFabricModProjectIds: { kaleidoscope_cookery: 'kaleidoscope_cookery', silicon: 'silicon' },
      fetchImpl: repairFetchFixture({
        kaleidoscope_cookery: [
          { id: 'bad', manifest: { id: 'kaleidoscope_cookery', version: '1.6.0.9-fabric+mc26.3', depends: { minecraft: '26.3' }, breaks: { kaleidoscope_end: '<=1.1.0' } } },
          { id: 'fixed', manifest: { id: 'kaleidoscope_cookery', version: '1.4.1.6', depends: { minecraft: '26.3' } } }
        ],
        silicon: [
          { id: 'bad', manifest: { id: 'silicon', version: '1.0.2+1.21.x-26.3', depends: { minecraft: '26.2' } } },
          { id: 'fixed', manifest: { id: 'silicon', version: '2.0.0', depends: { minecraft: '26.3' } } }
        ]
      }, '26.3')
    });
    const result = await engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true });
    const conflict = endVersion.startsWith('1.0.16');
    assert.equal(fs.existsSync(path.join(modsDir, 'cookery.jar')), !conflict);
    assert.equal(fs.existsSync(path.join(modsDir, 'a-dependent.jar')), true);
    assert.equal(fs.existsSync(path.join(modsDir, 'end.jar')), true);
    assert.equal(fs.existsSync(path.join(modsDir, 'silicon.jar')), false);
    assert.equal(fs.existsSync(path.join(modsDir, 'silicon-fixed.jar')), true);
    assert.equal(fs.existsSync(path.join(modsDir, 'kaleidoscope_cookery-fixed.jar')), conflict);
    assert.deepEqual(fs.readdirSync(path.join(modsDir, '.x-disabled-mods')), []);
    assert.equal(result.reinstalledMods.length, conflict ? 2 : 1);
    assert.equal(result.retiredIncompatibleMods.length, 0);
    assert.match(result.warnings.join(' '), /neu installiert/u);
  });
}

test('Play reinstalls a protected bundle and rejects a falsely tagged nested Silicon build', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-nested-silicon-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods');
  fs.mkdirSync(modsDir);
  const nestedName = 'META-INF/jars/silicon.jar';
  const nested = mc => createStoredZip([['fabric.mod.json', JSON.stringify({
    id: 'silicon', version: '1.0.2', depends: { minecraft: mc }
  })]]);
  const root = version => ({ id: 'silicon_bundle', version, depends: { minecraft: '26.3' }, jars: [{ file: nestedName }] });
  const oldPath = path.join(modsDir, 'old-bundle.jar');
  fs.writeFileSync(oldPath, createStoredZip([['fabric.mod.json', JSON.stringify(root('1.0.0'))], [nestedName, nested('26.2')]]));
  const context = { versionId: 'fabric-26.3', minecraftVersion: '26.3', modsDir,
    libraryDir: path.join(directory, 'library'), stateFile: path.join(directory, 'mods-state.json') };
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    requiredManagedProjectIds: ['silicon_bundle'], knownFabricModProjectIds: { silicon_bundle: 'silicon_bundle' },
    fetchImpl: repairFetchFixture({ silicon_bundle: [
      { id: 'wrong-nested', manifest: root('3.0.0'), entries: [[nestedName, nested('26.2')]] },
      { id: 'fixed', manifest: root('2.0.0'), entries: [[nestedName, nested('26.3')]] }
    ] }, '26.3')
  });
  const result = await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
  assert.equal(result.blocked, false);
  assert.equal(fs.existsSync(path.join(modsDir, 'silicon_bundle-fixed.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'silicon_bundle-wrong-nested.jar')), false);
  assert.equal(fs.existsSync(oldPath), false);
  assert.deepEqual(fs.readdirSync(path.join(modsDir, '.x-disabled-mods')), []);
  const state = JSON.parse(fs.readFileSync(context.stateFile));
  assert.deepEqual(state.autoDisabledProjects, []);
  assert.equal(state.projects.silicon_bundle.versions['26.3'].versionNumber, '2.0.0');
});

for (const minecraftVersion of ['26.2', '26.3']) {
  test(`Play selects the ${minecraftVersion} variant from a universal Silicon bundle`, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-universal-silicon-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const modsDir = path.join(directory, 'mods');
    fs.mkdirSync(modsDir);
    const nestedNames = ['26.1', '26.2', '26.3'].map(mc => `META-INF/jars/Silicon-${mc}.jar`);
    const nestedJars = ['26.1', '26.2', '26.3'].map(mc => createStoredZip([
      ['fabric.mod.json', JSON.stringify({ id: 'silicon', version: '1.0.2', depends: { minecraft: mc } })],
      ['test.class', Buffer.from(`unchanged code for ${mc}`)]
    ]));
    const root = { id: 'silicon_bundle', version: '1.0.2', depends: { silicon: '*' },
      jars: [...nestedNames.map(file => ({ file })), { file: 'META-INF/jars/other.jar' }] };
    const entries = [...nestedNames.map((name, i) => [name, nestedJars[i]]),
      ['META-INF/jars/other.jar', createStoredZip([['fabric.mod.json', JSON.stringify({ id: 'other', version: '1' })]])],
      ['LICENSE', 'Original license text'], ['assets/icon.png', 'original icon bytes']];
    const oldPath = path.join(modsDir, 'silicons.jar');
    fs.writeFileSync(oldPath, createStoredZip([['fabric.mod.json', JSON.stringify(root)], ...entries]));
    const context = { versionId: `fabric-${minecraftVersion}`, minecraftVersion, modsDir,
      libraryDir: path.join(directory, 'library'), stateFile: path.join(directory, 'mods-state.json') };
    const fixture = repairFetchFixture({ MdNZOBlg: [{ id: 'universal', manifest: root, entries }] }, minecraftVersion);
    let downloads = 0;
    const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
      knownFabricModProjectIds: { silicon_bundle: 'MdNZOBlg' },
      fetchImpl: async url => {
        if (String(url).startsWith('https://fixtures.test/')) downloads += 1;
        return fixture(url);
      }
    });
    const result = await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
    assert.equal(result.blocked, false);
    assert.equal(downloads, 1);
    const state = JSON.parse(fs.readFileSync(context.stateFile));
    const version = state.projects.MdNZOBlg.versions[minecraftVersion];
    const { readZipEntry } = require('../src/core/zip-entry-reader');
    const actual = JSON.parse(readZipEntry(version.libraryPath, 'fabric.mod.json'));
    assert.equal(actual.id, 'silicon_bundle');
    assert.deepEqual(actual.jars.map(jar => jar.file), [`META-INF/jars/Silicon-${minecraftVersion}.jar`, 'META-INF/jars/other.jar']);
    assert.deepEqual(readZipEntry(version.libraryPath, `META-INF/jars/Silicon-${minecraftVersion}.jar`), nestedJars[minecraftVersion === '26.2' ? 1 : 2]);
    assert.equal(readZipEntry(version.libraryPath, 'LICENSE').toString(), 'Original license text');
    assert.equal(readZipEntry(version.libraryPath, 'assets/icon.png').toString(), 'original icon bytes');
    assert.notEqual(version.sha1, version.sourceSha1);
    assert.equal(version.sha1, crypto.createHash('sha1').update(fs.readFileSync(version.libraryPath)).digest('hex'));
    assert.deepEqual(fs.readdirSync(path.join(modsDir, '.x-disabled-mods')), []);
    await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
    assert.equal(downloads, 1, 'The prepared, verified variant must not be downloaded on every Play');
  });
}

test('repair can upgrade the other mod when no Cookery replacement is compatible', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-upgrade-end-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods');
  const cookery = { id: 'kaleidoscope_cookery', version: '1.6.0.9', depends: { minecraft: '26.3' }, breaks: { kaleidoscope_end: '<=1.1.0' } };
  writeFabricJar(path.join(modsDir, 'cookery.jar'), cookery.id, cookery.version, cookery.depends, { breaks: cookery.breaks });
  writeFabricJar(path.join(modsDir, 'end.jar'), 'kaleidoscope_end', '1.0.16', { minecraft: '26.3' });
  const context = { versionId: 'fabric-26.3', minecraftVersion: '26.3', modsDir,
    libraryDir: path.join(directory, 'library'), stateFile: path.join(directory, 'mods-state.json') };
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    knownFabricModProjectIds: { kaleidoscope_cookery: 'kaleidoscope_cookery', kaleidoscope_end: 'kaleidoscope_end' },
    fetchImpl: repairFetchFixture({
      kaleidoscope_cookery: [{ id: 'still-conflicting', manifest: cookery }],
      kaleidoscope_end: [{ id: 'fixed', manifest: { id: 'kaleidoscope_end', version: '1.1.1', depends: { minecraft: '26.3', kaleidoscope_cookery: '>=1.4.1.6' } } }]
    }, '26.3')
  });
  const result = await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
  assert.equal(result.blocked, false);
  assert.equal(fs.existsSync(path.join(modsDir, 'cookery.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'kaleidoscope_end-fixed.jar')), true);
  assert.deepEqual(fs.readdirSync(path.join(modsDir, '.x-disabled-mods')), []);
});

test('Cookery repair upgrades End and preserves the API required by Nether', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-cookery-nether-api-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods');
  const eventClass = 'com/github/ysbbbbbb/kaleidoscopecookery/util/event/IKCEvent.class';
  const cookery = { id: 'kaleidoscope_cookery', version: '1.6.0.6', depends: { minecraft: '26.3' }, breaks: { rrv: '<8.0.0' } };
  writeFabricJar(path.join(modsDir, 'cookery.jar'), cookery.id, cookery.version, cookery.depends, { breaks: cookery.breaks });
  writeFabricJar(path.join(modsDir, 'end.jar'), 'kaleidoscope_end', '1.0.16', { minecraft: '26.3', kaleidoscope_cookery: '>=1.4.1.6' });
  const nether = { id: 'kaleidoscope_nether', version: '1.1.15', depends: { minecraft: '26.3', kaleidoscope_cookery: '>=1.4.1.6' } };
  fs.writeFileSync(path.join(modsDir, 'nether.jar'), createStoredZip([
    ['fabric.mod.json', JSON.stringify(nether)],
    ['com/bmt/kaleidoscope_nether/event/KNEventSubscriber.class', eventClass.replace(/\.class$/, '')]
  ]));
  const context = { versionId: 'fabric-26.3', minecraftVersion: '26.3', modsDir,
    libraryDir: path.join(directory, 'library'), stateFile: path.join(directory, 'mods-state.json') };
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    knownFabricModProjectIds: { kaleidoscope_cookery: 'cookery', kaleidoscope_end: 'end', kaleidoscope_nether: 'nether' },
    fetchImpl: repairFetchFixture({
      cookery: [
        { id: 'fixed', manifest: { ...cookery, version: '1.6.0.9', breaks: { kaleidoscope_end: '<=1.1.0' } }, entries: [[eventClass, 'event interface bytes']] },
        { id: 'missing-api', manifest: cookery }
      ],
      end: [
        { id: 'fixed', versionType: 'beta', manifest: { id: 'kaleidoscope_end', version: '1.1.0.2', depends: { minecraft: '26.3', kaleidoscope_cookery: '>=1.6.0.7' } } },
        { id: 'old-stable', manifest: { id: 'kaleidoscope_end', version: '1.0.16', depends: { minecraft: '26.3', kaleidoscope_cookery: '>=1.4.1.6' } } }
      ],
      nether: [{ id: 'unchanged', manifest: nether }]
    }, '26.3')
  });
  const result = await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
  assert.equal(result.blocked, false);
  assert.equal(fs.existsSync(path.join(modsDir, 'cookery-fixed.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'end-fixed.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, 'nether.jar')), true);
  assert.deepEqual(fs.readdirSync(path.join(modsDir, '.x-disabled-mods')), []);
});

test('Play reinstalls previously auto-disabled mods and respects manually disabled mods', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-auto-disabled-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods');
  const disabledDir = path.join(modsDir, '.x-disabled-mods');
  const oldPath = path.join(disabledDir, 'silicon-old.jar');
  writeFabricJar(oldPath, 'silicon', '1.0.0', { minecraft: '26.2' });
  writeFabricJar(path.join(disabledDir, 'manual.jar'), 'manual', '1.0.0', { minecraft: '26.2' });
  const context = { versionId: 'fabric-26.3', minecraftVersion: '26.3', modsDir,
    libraryDir: path.join(directory, 'library'), stateFile: path.join(directory, 'mods-state.json') };
  fs.writeFileSync(context.stateFile, JSON.stringify({ version: 1,
    projects: { silicon: { projectId: 'silicon', versions: { '26.3': { fileName: 'silicon-old.jar', libraryPath: oldPath } } } },
    disabledProjects: ['silicon'], autoDisabledProjects: ['silicon'],
    activeSync: { minecraftVersion: '26.3', files: [] }
  }));
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    fetchImpl: repairFetchFixture({ silicon: [{ id: 'fixed', manifest: { id: 'silicon', version: '2.0.0', depends: { minecraft: '26.3' } } }] }, '26.3')
  });
  await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
  assert.equal(fs.existsSync(path.join(modsDir, 'silicon-fixed.jar')), true);
  assert.deepEqual(fs.readdirSync(disabledDir), ['manual.jar']);
  const state = JSON.parse(fs.readFileSync(context.stateFile));
  assert.deepEqual(state.autoDisabledProjects, []);
  assert.deepEqual(state.disabledProjects, []);
});

test('Grand Teleport stays enabled unless the current crash report identifies it', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-grand-teleport-crash-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const fileName = 'grand-teleport-26.2-build252.jar';
  const targetPath = path.join(modsDir, fileName);
  const libraryPath = path.join(libraryDir, 'LPdgJJ0B', 'MwZpmhWp', fileName);
  writeFabricJar(targetPath, 'gtalike_teleport', '26.2-build252');
  writeFabricJar(libraryPath, 'gtalike_teleport', '26.2-build252');
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      LPdgJJ0B: {
        projectId: 'LPdgJJ0B',
        title: 'Grand Teleport (GTP)',
        slug: 'gtp',
        versions: {
          '26.2': { libraryPath, fileName, sha1: '', dependencies: [] }
        }
      }
    },
    disabledProjects: [],
    autoDisabledProjects: [],
    disabledProjectReasons: {},
    activeSync: { minecraftVersion: '26.2', files: [{ projectId: 'LPdgJJ0B', targetPath, libraryPath, fileName }] },
    observedMods: [],
    operationLog: []
  }));
  const context = { versionId: 'fabric-loader-0.16.10-26.2', minecraftVersion: '26.2', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({
    fetchImpl: async () => { throw new Error('An up-to-date installed mod must not trigger a download.'); },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true });
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(result.disabledProjects.includes('LPdgJJ0B'), false);
  assert.equal(state.disabledProjects.includes('LPdgJJ0B'), false);
  assert.equal(state.disabledProjectReasons.LPdgJJ0B, undefined);
  assert.equal(fs.existsSync(targetPath), true);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-disabled-mods', fileName)), false);
  assert.equal(state.activeSync.files.some((entry) => entry.projectId === 'LPdgJJ0B'), true);
});

test('a hidden required mod remains enabled when its manifest reports an incompatible Minecraft version', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-required-protection-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const targetPath = path.join(modsDir, 'required.jar');
  const libraryPath = path.join(libraryDir, 'required.jar');
  writeFabricJar(targetPath, 'required', '1.0.0', { minecraft: '1.19.4' });
  fs.mkdirSync(libraryDir, { recursive: true });
  fs.copyFileSync(targetPath, libraryPath);
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: { required: { projectId: 'required', title: 'Required', versions: {
      '1.20.1': { versionId: 'installed', fileName: 'required.jar', libraryPath, dependencies: [] }
    } } },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: [{ projectId: 'required', targetPath, libraryPath, fileName: 'required.jar' }] },
    observedMods: [], operationLog: []
  }));
  const context = { versionId: 'fabric-1.20.1', minecraftVersion: '1.20.1', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({
    configDir: tempDir, requiredManagedProjectIds: ['required'], hiddenProjectIds: ['required'],
    getActiveModContext: () => context, getEffectiveSelectedVersionId: () => context.versionId,
    fetchImpl: async () => { throw new Error('Network unavailable'); }
  });
  await assert.rejects(
    engine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true }),
    /Required:/u
  );
  assert.equal(fs.existsSync(targetPath), true);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-disabled-mods', 'required.jar')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).autoDisabledProjects, []);
});

test('getInstalledMods archives duplicate imported Fabric mods without deleting them', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const oldJar = path.join(modsDir, 'duplicate-old.jar');
  const newJar = path.join(modsDir, 'duplicate-new.jar');
  writeFabricJar(oldJar, 'duplicate-mod', '1.0.0');
  writeFabricJar(newJar, 'duplicate-mod', '2.0.0');

  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  await engine.getInstalledMods('profile-1');
  assert.equal(fs.existsSync(newJar), true);
  assert.equal(fs.existsSync(oldJar), false);
  assert.equal(fs.existsSync(path.join(tempDir, 'library', '.removed', 'duplicates', 'duplicate-old.jar')), true);
});

test('cleanupDuplicateMods archives imported numbered duplicate copies', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const originalJar = path.join(modsDir, 'entity_model_features-3.2.6-26.2-fabric.jar');
  const copyTwoJar = path.join(modsDir, 'entity_model_features-3.2.6-26.2-fabric-2.jar');
  const copyThreeJar = path.join(modsDir, 'entity_model_features-3.2.6-26.2-fabric-3.jar');
  writeFabricJar(originalJar, 'entity_model_features', '3.2.6');
  writeFabricJar(copyTwoJar, 'entity_model_features', '3.2.6');
  writeFabricJar(copyThreeJar, 'entity_model_features', '3.2.6');
  fs.utimesSync(originalJar, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  fs.utimesSync(copyTwoJar, new Date('2022-01-01T00:00:00Z'), new Date('2022-01-01T00:00:00Z'));
  fs.utimesSync(copyThreeJar, new Date('2023-01-01T00:00:00Z'), new Date('2023-01-01T00:00:00Z'));

  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '26.2', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '26.2', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '26.2',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const cleanupResult = await engine.cleanupDuplicateMods('profile-1');
  assert.equal(cleanupResult.removed, 2);
  assert.equal(fs.existsSync(originalJar), true);
  assert.equal(fs.existsSync(copyTwoJar), false);
  assert.equal(fs.existsSync(copyThreeJar), false);
  const archiveDirectory = path.join(tempDir, 'library', '.removed', 'duplicates');
  assert.equal(fs.existsSync(path.join(archiveDirectory, path.basename(copyTwoJar))), true);
  assert.equal(fs.existsSync(path.join(archiveDirectory, path.basename(copyThreeJar))), true);
});

test('cleanup preserves numbered mods and archives only confirmed duplicates', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const numberedOnly = path.join(modsDir, 'unrelated-mod-7.jar');
  const originalJar = path.join(modsDir, 'texture-features.jar');
  const duplicateJar = path.join(modsDir, 'texture-features-copy.jar');
  writeFabricJar(numberedOnly, 'unrelated-mod', '7.0.0');
  writeFabricJar(originalJar, 'texture-features', '1.0.0');
  writeFabricJar(duplicateJar, 'texture-features', '1.0.1');
  fs.utimesSync(originalJar, new Date('2022-01-01T00:00:00Z'), new Date('2022-01-01T00:00:00Z'));
  fs.utimesSync(duplicateJar, new Date('2021-01-01T00:00:00Z'), new Date('2021-01-01T00:00:00Z'));

  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '26.2', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '26.2', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '26.2',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const result = await engine.cleanupNumberedAndDuplicateMods('profile-1');
  assert.equal(result.numberedRemoved, 0);
  assert.equal(fs.existsSync(numberedOnly), true);
  assert.equal(fs.existsSync(originalJar), true);
  assert.equal(fs.existsSync(duplicateJar), false);
  assert.equal(fs.existsSync(path.join(tempDir, 'library', '.removed', 'duplicates', path.basename(duplicateJar))), true);
});

test('dash-two filename rules do not delete valid mods during scans', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const activeCopy = path.join(modsDir, 'required-copy-2.jar');
  const libraryCopy = path.join(libraryDir, 'required-copy-2.jar');
  writeFabricJar(activeCopy, 'required-copy', '1.0.0');
  writeFabricJar(libraryCopy, 'required-copy', '1.0.0');

  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '26.2', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '26.2', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '26.2',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  await engine.getInstalledMods('profile-1', { skipManagedSync: true });
  assert.equal(fs.existsSync(activeCopy), true);
  assert.equal(fs.existsSync(libraryCopy), true);
});

test('launch quarantine preserves corrupt mod bytes for recovery', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-corrupt-quarantine-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const corruptMod = path.join(modsDir, 'truncated.jar');
  const corruptBytes = Buffer.from('truncated-but-preserved');
  fs.mkdirSync(modsDir, { recursive: true });
  fs.writeFileSync(corruptMod, corruptBytes);
  const context = { versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile };
  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  const result = engine.quarantineCorruptedModsForLaunch(context);
  const archivedMod = path.join(modsDir, '.x-disabled-mods', 'truncated.jar');
  assert.deepEqual(result.quarantined, ['truncated.jar']);
  assert.equal(fs.existsSync(corruptMod), false);
  assert.deepEqual(fs.readFileSync(archivedMod), corruptBytes);
});

test('launch preflight can pass its own reservation without unlocking regular mod changes', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-launch-reservation-'));
  const context = {
    versionId: 'profile-1',
    modsDir: path.join(tempDir, 'mods'),
    libraryDir: path.join(tempDir, 'library'),
    minecraftVersion: '1.20.1',
    stateFile: path.join(tempDir, 'mods-state.json')
  };
  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    isMinecraftRunning: ({ allowLaunchReservation = false } = {}) => !allowLaunchReservation
  });

  assert.deepEqual(engine.quarantineCorruptedModsForLaunch(context, { launchPreflight: true }), {
    quarantined: [],
    warnings: []
  });
  const preflightResult = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    launchPreflight: true
  });
  assert.equal(preflightResult.warnings.some((warning) => /Minecraft is running/u.test(warning)), false);

  assert.throws(
    () => engine.quarantineCorruptedModsForLaunch(context),
    /Minecraft is running/u
  );
  const regularSyncResult = await engine.syncManagedModsForVersion(context.versionId, { modContext: context });
  assert.match(regularSyncResult.warnings.join(' '), /Minecraft is running/u);
});

test('managed sync recognizes Fabric mods embedded in nested JARs', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-nested-fabric-'));
  const modsDir = path.join(tempDir, 'mods');
  const context = {
    versionId: 'profile-1',
    modsDir,
    libraryDir: path.join(tempDir, 'library'),
    minecraftVersion: '26.3',
    stateFile: path.join(tempDir, 'mods-state.json')
  };
  const nestedJar = createStoredZip([
    ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'c2me-base', version: '1.0.0', depends: {} })]
  ]);
  const parentManifest = {
    schemaVersion: 1,
    id: 'c2me',
    version: '1.0.0',
    depends: { 'c2me-base': '*', minecraft: '26.3' },
    jars: [{ file: 'META-INF/jars/c2me-base.jar' }]
  };
  fs.mkdirSync(modsDir, { recursive: true });
  fs.writeFileSync(path.join(modsDir, 'c2me.jar'), createStoredZip([
    ['fabric.mod.json', JSON.stringify(parentManifest)],
    ['META-INF/jars/c2me-base.jar', nestedJar]
  ]));
  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected Modrinth request: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    launchPreflight: true
  });
  assert.notEqual(result.blocked, true);
  assert.doesNotMatch(result.warnings.join(' '), /c2me-base/u);
});

test('Minecraft 26.3 preflight installs Searchables once and reuses compatible Fabric API', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-263-dependency-chain-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const context = {
    versionId: 'fabric-loader-0.19.5-26.3',
    modsDir,
    libraryDir,
    minecraftVersion: '26.3',
    loaderVersion: '0.19.5',
    loader: 'fabric',
    stateFile
  };
  const fabricApi = createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'fabric-api',
    version: '0.161.0+26.3',
    depends: { fabricloader: '>=0.19.3', java: '>=25', minecraft: '~26.3-' }
  })]]);
  const controlling = createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'controlling',
    version: '26.3.3',
    depends: { fabricloader: '>=0.19.5', java: '>=25', minecraft: '26.3', searchables: '>=1.0.2', 'fabric-api': '*' }
  })]]);
  const searchables = createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'searchables',
    version: '1.0.2',
    depends: { fabricloader: '>=0.19.5', java: '>=25', minecraft: '26.3', 'fabric-api': '*' }
  })]]);
  fs.mkdirSync(modsDir, { recursive: true });
  fs.mkdirSync(libraryDir, { recursive: true });
  fs.writeFileSync(path.join(modsDir, 'fabric-api.jar'), fabricApi);
  fs.writeFileSync(path.join(modsDir, 'Controlling.jar'), controlling);
  fs.writeFileSync(path.join(libraryDir, 'missing-fabric-api.jar'), fabricApi);
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      'P7dR8mSH': {
        projectId: 'P7dR8mSH',
        slug: 'fabric-api',
        title: 'Fabric API',
        installationSource: 'dependency',
        versions: {
          '26.3': {
            versionId: 'stale-fabric-api-cache',
            versionName: '0.161.0+26.3',
            versionNumber: '0.161.0+26.3',
            libraryPath: path.join(libraryDir, 'missing-fabric-api.jar'),
            fileName: 'fabric-api.jar'
          }
        }
      }
    },
    disabledProjects: [],
    autoDisabledProjects: [],
    disabledProjectReasons: {},
    activeSync: { minecraftVersion: '26.3', files: [] },
    observedMods: [],
    operationLog: []
  }));
  let searchablesDownloads = 0;
  let fabricApiProjectRequests = 0;
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.includes('/project/P7dR8mSH')) {
      fabricApiProjectRequests += 1;
      throw new Error('Installed Fabric API must be reused.');
    }
    if (value.includes('/project/fuuu3xnx/version')) {
      return { ok: true, json: async () => [{
        id: 'searchables-1.0.2',
        name: 'Searchables 1.0.2',
        version_number: '1.0.2',
        version_type: 'release',
        loaders: ['fabric'],
        game_versions: ['26.3'],
        files: [{ filename: 'Searchables-fabric-26.3-1.0.2.jar', primary: true, url: 'https://example.com/searchables.jar', hashes: {} }],
        dependencies: [{ project_id: 'P7dR8mSH', dependency_type: 'required' }]
      }] };
    }
    if (value.includes('/project/fuuu3xnx')) {
      return { ok: true, json: async () => ({ id: 'fuuu3xnx', slug: 'searchables', title: 'Searchables', project_type: 'mod' }) };
    }
    if (value === 'https://example.com/searchables.jar') {
      searchablesDownloads += 1;
      return { ok: true, arrayBuffer: async () => searchables };
    }
    throw new Error(`Unexpected URL: ${value}`);
  };
  const engine = createModsEngine({
    fetchImpl,
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    modrinthProjectIdAliases: { searchables: 'fuuu3xnx' },
    knownFabricModProjectIds: { searchables: 'fuuu3xnx', 'fabric-api': 'P7dR8mSH' },
    fabricApiProjectId: 'P7dR8mSH'
  });

  const installedBeforePreflight = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  assert.ok(installedBeforePreflight.some((entry) => entry.name === 'Fabric API' || entry.fileName === 'fabric-api.jar'));

  const firstResult = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    launchPreflight: true
  });
  assert.notEqual(firstResult.blocked, true);
  assert.equal(engine.hasVerifiedLaunchPreflight(context, { ensureStandardMods: false }), true);
  const transientOperationFile = path.join(modsDir, '.x-launcher-operation.json');
  fs.writeFileSync(transientOperationFile, '{"running":false}');
  assert.equal(engine.hasVerifiedLaunchPreflight(context, { ensureStandardMods: false }), true,
    'transient non-JAR operation files must not invalidate the verified mod snapshot');
  fs.unlinkSync(transientOperationFile);
  assert.equal(searchablesDownloads, 1);
  assert.equal(fabricApiProjectRequests, 0);
  assert.equal(fs.existsSync(path.join(modsDir, 'Searchables-fabric-26.3-1.0.2.jar')), true);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-launcher-staging')), false);

  const installedSearchables = path.join(modsDir, 'Searchables-fabric-26.3-1.0.2.jar');
  const installedBytes = fs.readFileSync(installedSearchables);
  const staleState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  staleState.activeSync = { minecraftVersion: '26.3', files: [] };
  fs.writeFileSync(stateFile, JSON.stringify(staleState));
  const secondResult = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    launchPreflight: true
  });
  assert.notEqual(secondResult.blocked, true);
  assert.equal(searchablesDownloads, 1);
  assert.equal(fabricApiProjectRequests, 0);
  assert.deepEqual(fs.readFileSync(installedSearchables), installedBytes);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-launcher-staging')), false);
  const agedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  for (const project of Object.values(agedState.projects || {})) {
    for (const version of Object.values(project.versions || {})) version.updatedAt = '2020-01-01T00:00:00Z';
  }
  fs.writeFileSync(stateFile, JSON.stringify(agedState));
  let optionalRequests = 0;
  const offlineEngine = createModsEngine({
    fetchImpl: async () => { optionalRequests++; throw new Error('Unexpected update request during Play'); },
    configDir: tempDir, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    modrinthProjectIdAliases: { searchables: 'fuuu3xnx' },
    knownFabricModProjectIds: { searchables: 'fuuu3xnx', 'fabric-api': 'P7dR8mSH' },
    fabricApiProjectId: 'P7dR8mSH'
  });
  const agedResult = await offlineEngine.syncManagedModsForVersion(context.versionId, { modContext: context, launchPreflight: true });
  assert.notEqual(agedResult.blocked, true);
  assert.equal(optionalRequests, 0, 'verified compatible installed files must not trigger age-based update searches on Play');
});

test('launch preflight accepts MixinExtras supplied by Fabric Loader runtime', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-loader-runtime-dependency-'));
  const modsDir = path.join(tempDir, 'mods');
  const runtimeJar = path.join(tempDir, 'fabric-loader.jar');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const context = {
    versionId: 'fabric-loader-0.19.5-26.3',
    minecraftVersion: '26.3',
    loader: 'fabric',
    loaderVersion: '0.19.5',
    modsDir,
    libraryDir: path.join(tempDir, 'library'),
    stateFile,
    runtimeDependencyArchives: [runtimeJar]
  };
  const mixinExtras = createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'mixinextras',
    version: '0.5.5'
  })]]);
  fs.mkdirSync(modsDir, { recursive: true });
  fs.writeFileSync(path.join(modsDir, 'lithium.jar'), createStoredZip([['fabric.mod.json', JSON.stringify({
    schemaVersion: 1,
    id: 'lithium',
    version: '0.26.2+mc26.3',
    depends: { minecraft: '~26.3', fabricloader: '>=0.19.5', mixinextras: '>=0.5.5' }
  })]]));
  fs.writeFileSync(runtimeJar, createStoredZip([
    ['fabric.mod.json', JSON.stringify({
      schemaVersion: 1,
      id: 'fabricloader',
      version: '0.19.5',
      jars: [{ file: 'META-INF/jars/mixinextras.jar' }]
    })],
    ['META-INF/jars/mixinextras.jar', mixinExtras]
  ]));

  let requests = 0;
  const engine = createModsEngine({
    fetchImpl: async (url) => {
      requests += 1;
      throw new Error(`Unexpected Modrinth request: ${url}`);
    },
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    launchPreflight: true
  });
  assert.notEqual(result.blocked, true);
  assert.equal(requests, 0);
  assert.equal(fs.existsSync(path.join(modsDir, '.x-launcher-staging')), false);
});

test('launch validation allows unavailable protected standard mods but requires launch-critical mods', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-launch-validation-'));
  const context = {
    versionId: 'profile-1',
    modsDir: path.join(tempDir, 'mods'),
    libraryDir: path.join(tempDir, 'library'),
    minecraftVersion: '1.20.1',
    stateFile: path.join(tempDir, 'mods-state.json')
  };
  const engine = createModsEngine({
    fetchImpl: async () => { throw new Error('Unexpected fetch'); },
    configDir: tempDir,
    getActiveModContext: () => context,
    requiredManagedProjectIds: ['required', 'protected-standard'],
    launchRequiredManagedProjectIds: ['required']
  });

  assert.doesNotThrow(() => engine.assertLaunchRequiredModsSynced({
    autoDisabledProjects: ['protected-standard'],
    files: [{ projectId: 'required' }]
  }, '1.20.1'));
  assert.throws(
    () => engine.assertLaunchRequiredModsSynced({ autoDisabledProjects: ['required'], files: [] }, '1.20.1'),
    /Pflichtmod required nicht aktiv/u
  );
});

test('setInstalledModEnabled fails cleanly when moving a file does not actually complete', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const disabledDir = path.join(tempDir, '.x-disabled-mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const modPath = path.join(modsDir, 'moving-fail.jar');
  writeFabricJar(modPath, 'moving-fail', '1.0.0');

  const originalFs = fs;
  const partialFs = Object.create(fs);
  partialFs.mkdirSync = (...args) => originalFs.mkdirSync(...args);
  partialFs.existsSync = (targetPath) => originalFs.existsSync(targetPath) || targetPath === modPath;
  partialFs.renameSync = () => {
    throw new Error('simulated move failure');
  };
  partialFs.copyFileSync = (...args) => originalFs.copyFileSync(...args);
  partialFs.unlinkSync = (...args) => originalFs.unlinkSync(...args);
  partialFs.readdirSync = (...args) => originalFs.readdirSync(...args);
  partialFs.statSync = (...args) => originalFs.statSync(...args);
  partialFs.readFileSync = (...args) => originalFs.readFileSync(...args);
  partialFs.writeFileSync = (...args) => originalFs.writeFileSync(...args);

  const engine = createModsEngine({
    fetchImpl: async () => { throw new Error('Unexpected fetch'); },
    fsModule: partialFs,
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile, disabledModsDir: disabledDir }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile, disabledModsDir: disabledDir, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const result = await engine.setInstalledModEnabled(`file:${modPath}`, false);
  assert.equal(result.success, false);
  assert.equal(originalFs.existsSync(modPath), true);
  assert.equal(result.error.includes('simulated move failure') || result.error.includes('Mod-Datei'), true);
});

test('Keep import persists a special local status and bypasses Modrinth replacement', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-keep-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const sourcePath = path.join(tempDir, 'kept.jar');
  const stateFile = path.join(tempDir, 'mods-state.json');
  writeFabricJar(sourcePath, 'kept-mod');
  let fetched = false;
  const context = { versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile };
  const engine = createModsEngine({
    fetchImpl: async () => { fetched = true; throw new Error('Keep must not query Modrinth'); },
    configDir: tempDir, getActiveModContext: () => context, getEffectiveSelectedVersionId: () => context.versionId
  });

  const result = await engine.importDroppedMods([sourcePath], { mode: 'keep', requireManualApproval: false });
  assert.equal(result.success, true);
  assert.equal(fetched, false);
  const kept = (await engine.getInstalledMods(context.versionId, { skipManagedSync: true })).find((mod) => mod.fileName === 'kept.jar');
  assert.equal(kept.keptLocal, true);
  assert.equal(kept.sourceLabel, 'Behalten');
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).keptLocalMods.length, 1);
});

test('disabling a local mod also disables required dependencies and dependents', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-disable-chain-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const base = path.join(modsDir, 'base.jar');
  const target = path.join(modsDir, 'target.jar');
  const dependent = path.join(modsDir, 'dependent.jar');
  writeFabricJar(base, 'base');
  writeFabricJar(target, 'target', '1.0.0', { base: '*' });
  writeFabricJar(dependent, 'dependent', '1.0.0', { target: '*' });
  const context = { versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile };
  const engine = createModsEngine({
    fetchImpl: async () => { throw new Error('Unexpected fetch'); },
    configDir: tempDir, getActiveModContext: () => context, getEffectiveSelectedVersionId: () => context.versionId
  });

  const result = await engine.setInstalledModEnabled(`file:${target}`, false);
  assert.equal(result.success, true);
  assert.equal(result.disabledFiles.length, 3);
  assert.equal(fs.existsSync(base), false);
  assert.equal(fs.existsSync(target), false);
  assert.equal(fs.existsSync(dependent), false);
});

test('removeInstalledMod does not claim success when a delete verification fails', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const modPath = path.join(modsDir, 'delete-fail.jar');
  writeFabricJar(modPath, 'delete-fail', '1.0.0');

  const originalFs = fs;
  const failingDeleteFs = Object.create(fs);
  failingDeleteFs.mkdirSync = (...args) => originalFs.mkdirSync(...args);
  failingDeleteFs.existsSync = (targetPath) => originalFs.existsSync(targetPath) || targetPath === modPath;
  failingDeleteFs.unlinkSync = () => {
    /* simulate a failed delete; file remains on disk */
  };
  failingDeleteFs.renameSync = (...args) => originalFs.renameSync(...args);
  failingDeleteFs.copyFileSync = (...args) => originalFs.copyFileSync(...args);
  failingDeleteFs.readdirSync = (...args) => originalFs.readdirSync(...args);
  failingDeleteFs.statSync = (...args) => originalFs.statSync(...args);
  failingDeleteFs.readFileSync = (...args) => originalFs.readFileSync(...args);
  failingDeleteFs.writeFileSync = (...args) => originalFs.writeFileSync(...args);

  const engine = createModsEngine({
    fetchImpl: async () => { throw new Error('Unexpected fetch'); },
    fsModule: failingDeleteFs,
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const result = await engine.removeInstalledMod(`file:${modPath}`);
  assert.equal(result.success, false);
  assert.equal(originalFs.existsSync(modPath), true);
  assert.equal(result.error.includes('Mod-Datei') || result.error.includes('nicht') || result.error.includes('exists'), true);
});
test('getInstalledMods recognizes an externally deleted mod and removes its stored copies', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const removedDir = path.join(libraryDir, '.removed');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const modPath = path.join(modsDir, 'manual-mod-1.0.0.jar');
  const backupPath = path.join(removedDir, 'manual-mod-old.jar');
  writeFabricJar(modPath, 'manual-mod', '1.0.0');
  writeFabricJar(backupPath, 'manual-mod', '0.9.0');

  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir, minecraftVersion: '1.20.1', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  assert.equal((await engine.getInstalledMods('profile-1')).some((mod) => mod.fileName === 'manual-mod-1.0.0.jar'), true);
  fs.unlinkSync(modPath);

  const mods = await engine.getInstalledMods('profile-1');
  assert.equal(mods.some((mod) => mod.fileName === 'manual-mod-1.0.0.jar'), false);
  assert.equal(fs.existsSync(backupPath), false);
});

test('getInstalledMods includes nested JARs, ignores extension casing, and deduplicates identities', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-engine-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const nestedDir = path.join(modsDir, 'nested', 'client');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const firstPath = path.join(nestedDir, 'Nested-Mod-1.0.JAR');
  const duplicatePath = path.join(modsDir, 'nested-mod-copy.jar');
  const otherPath = path.join(modsDir, 'other-mod.jar');
  writeFabricJar(firstPath, 'nested-mod', '1.0.0');
  writeFabricJar(duplicatePath, 'nested-mod', '1.0.1');
  writeFabricJar(otherPath, 'other-mod', '1.0.0');
  fs.utimesSync(firstPath, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  fs.utimesSync(duplicatePath, new Date('2021-01-01T00:00:00Z'), new Date('2021-01-01T00:00:00Z'));

  const engine = createModsEngine({
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); },
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile }),
    getModrinthInstallContext: () => ({ versionId: 'profile-1', modsDir, libraryDir: path.join(tempDir, 'library'), minecraftVersion: '1.20.1', stateFile, type: 'profile', name: 'Test Profile' }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    getModrinthTargetChangeWarning: () => '',
    installDownloadableModrinthProject: async () => ({ success: false, error: 'unsupported' }),
    installModrinthModpack: async () => ({ success: false, error: 'unsupported' }),
    updateDownloadableModrinthProjects: async () => ({ updated: 0, total: 0, warnings: [] }),
    getInstalledDownloadableModrinthEntries: async () => []
  });

  const mods = await engine.getInstalledMods('profile-1');
  assert.equal(mods.length, 2);
  assert.equal(mods.filter((mod) => ['Nested-Mod-1.0.JAR', 'nested-mod-copy.jar'].includes(mod.fileName)).length, 1);
  assert.equal(mods.some((mod) => mod.fileName === 'other-mod.jar'), true);
  assert.equal(fs.existsSync(duplicatePath), true);
  assert.equal(fs.existsSync(firstPath), false);
});

function createDependencyRemovalFixture({ shared = true, dependencySource = 'dependency', running = false, requiredProjects = [] } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-dependency-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  fs.mkdirSync(modsDir, { recursive: true });
  const ids = shared ? ['a', 'b', 'c'] : ['a', 'b'];
  const files = Object.fromEntries(ids.map((id) => [id, path.join(modsDir, `${id}.jar`)]));
  ids.forEach((id) => writeFabricJar(files[id], id));
  const dependency = { projectId: 'b', dependencyType: 'required' };
  const projects = {
    a: { projectId: 'a', title: 'Mod A', installationSource: 'manual', versions: { '1.20.1': { dependencies: [dependency] } } },
    b: { projectId: 'b', title: 'Mod B', installationSource: dependencySource, versions: { '1.20.1': { dependencies: [] } } }
  };
  if (shared) projects.c = { projectId: 'c', title: 'Mod C', installationSource: 'manual', versions: { '1.20.1': { dependencies: [dependency] } } };
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1, projects, disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: ids.map((id) => ({ projectId: id, targetPath: files[id] })) },
    observedMods: [], operationLog: []
  }));
  const context = { versionId: 'fabric-1.20.1', minecraftVersion: '1.20.1', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({
    fsModule: fs, pathModule: path, fetchImpl: async () => { throw new Error('network not expected'); },
    configDir: tempDir, getActiveModContext: () => context, getEffectiveSelectedVersionId: () => context.versionId,
    requiredManagedProjectIds: requiredProjects,
    isMinecraftRunning: () => running
  });
  return { engine, files, stateFile };
}

test('shared automatic dependencies are removed only after their final parent', async () => {
  const { engine, files } = createDependencyRemovalFixture();
  assert.equal((await engine.removeInstalledMod('project:b')).success, false);
  assert.equal((await engine.removeInstalledMod('project:a')).success, true);
  assert.equal(fs.existsSync(files.b), true);
  const result = await engine.removeInstalledMod('project:c');
  assert.deepEqual(result.autoRemovedDependencies, ['b']);
  assert.equal(fs.existsSync(files.b), false);
});

test('manual dependencies survive removal of their final parent', async () => {
  const { engine, files } = createDependencyRemovalFixture({ shared: false, dependencySource: 'manual' });
  assert.equal((await engine.removeInstalledMod('project:a')).success, true);
  assert.equal(fs.existsSync(files.b), true);
});

test('disabling a managed mod disables its dependency component in both directions', async () => {
  const { engine, stateFile } = createDependencyRemovalFixture();
  const result = await engine.setInstalledModEnabled('project:a', false);
  assert.equal(result.success, true);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.deepEqual(new Set(state.disabledProjects), new Set(['a', 'b', 'c']));
});

test('disabling a dependency component cannot disable a required managed mod', async () => {
  const { engine, stateFile, files } = createDependencyRemovalFixture({ requiredProjects: ['c'] });
  const result = await engine.setInstalledModEnabled('project:b', false);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(result.success, false);
  assert.deepEqual(state.disabledProjects, []);
  assert.equal(fs.existsSync(files.c), true);
});

test('hidden mods can be toggled and stay disabled through launch while Fabric API stays active', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-mod-toggle-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const context = { versionId: 'fabric-1.20.1', minecraftVersion: '1.20.1', type: 'profile',
    modsDir: path.join(directory, 'mods'), libraryDir: path.join(directory, 'library'),
    stateFile: path.join(directory, 'state.json') };
  const apiId = 'P7dR8mSH';
  const projects = {};
  const files = [];
  for (const [projectId, modId] of [[apiId, 'fabric-api'], ['hidden', 'hidden'], ['bundle', 'bundle']]) {
    const libraryPath = path.join(context.libraryDir, `${modId}.jar`);
    writeFabricJar(libraryPath, modId, '1.0.0', modId === 'fabric-api' ? {} : { 'fabric-api': '*' });
    const targetPath = path.join(context.modsDir, `${modId}.jar`);
    fs.mkdirSync(context.modsDir, { recursive: true });
    fs.copyFileSync(libraryPath, targetPath);
    projects[projectId] = { projectId, slug: modId, versions: { '1.20.1': {
      libraryPath, fileName: `${modId}.jar`, updatedAt: new Date().toISOString(),
      dependencies: modId === 'fabric-api' ? [] : [{ projectId: apiId, dependencyType: 'required' }]
    } } };
    files.push({ projectId, targetPath, minecraftVersion: '1.20.1' });
  }
  const localPath = path.join(context.modsDir, 'local-hidden.jar');
  writeFabricJar(localPath, 'local-hidden', '1.0.0', { 'fabric-api': '*' });
  fs.writeFileSync(context.stateFile, JSON.stringify({ version: 1, projects,
    disabledProjects: [], autoDisabledProjects: [], activeSync: { minecraftVersion: '1.20.1', files } }));
  const options = { configDir: directory, getActiveModContext: () => context,
    fetchImpl: async () => { throw new Error('No downloads expected'); },
    requiredManagedProjectIds: [apiId, 'hidden'], hiddenProjectIds: [apiId, 'hidden', 'bundle'],
    hiddenSlugs: ['fabric-api', 'hidden', 'bundle', 'local-hidden'],
    requiredBundledMods: [{ projectId: 'bundle', slug: 'bundle', fileName: 'bundle.jar',
      assetPath: path.join(context.libraryDir, 'bundle.jar') }] };
  let engine = createModsEngine(options);
  const installed = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  assert.equal(installed.length, 4);
  for (const mod of installed) {
    assert.equal(mod.hiddenInModsTab, true);
    assert.equal(mod.canDisable, mod.projectId !== apiId);
  }
  assert.equal((await engine.setInstalledModEnabled(`project:${apiId}`, false)).success, false);
  assert.equal((await engine.setInstalledModEnabled(`file:${path.join(context.modsDir, 'fabric-api.jar')}`, false)).success, false);
  for (const modId of ['project:hidden', 'project:bundle', `file:${localPath}`]) {
    assert.equal((await engine.setInstalledModEnabled(modId, false)).success, true);
  }
  engine = createModsEngine(options);
  const result = await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true, refreshDisabledProjects: true });
  assert.doesNotThrow(() => engine.assertLaunchRequiredModsSynced(result, '1.20.1'));
  const afterLaunch = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  assert.equal(afterLaunch.length, 4);
  for (const mod of afterLaunch) assert.equal(mod.enabled, mod.projectId === apiId);
  assert.equal(fs.existsSync(path.join(context.modsDir, 'fabric-api.jar')), true);
  for (const mod of afterLaunch.filter(entry => entry.enabled === false)) {
    assert.equal((await engine.setInstalledModEnabled(mod.id, true)).success, true);
  }
  const enabled = await engine.getInstalledMods(context.versionId);
  assert.equal(enabled.length, 4);
  assert.equal(enabled.every(mod => mod.enabled), true);
});

test('Minecraft runtime lock blocks backend mod deletion', async () => {
  const { engine, files } = createDependencyRemovalFixture({ shared: false, running: true });
  const result = await engine.removeInstalledMod('project:a');
  assert.equal(result.success, false);
  assert.match(result.error, /Minecraft is running/u);
  assert.equal(fs.existsSync(files.a), true);
});

test('version adaptation keeps an existing mod when its replacement download fails', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-transaction-test-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const oldLibraryPath = path.join(libraryDir, 'example', 'old', 'example.jar');
  const oldTargetPath = path.join(modsDir, 'example.jar');
  writeFabricJar(oldLibraryPath, 'example', '1.0.0');
  writeFabricJar(oldTargetPath, 'example', '1.0.0');
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      example: {
        projectId: 'example', title: 'Example', slug: 'example', installationSource: 'manual', versions: {
          '1.20.1': { versionId: 'old', versionNumber: '1.0.0', fileName: 'example.jar', libraryPath: oldLibraryPath, sha1: '', dependencies: [] }
        }
      }
    },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: [{ projectId: 'example', targetPath: oldTargetPath, libraryPath: oldLibraryPath, fileName: 'example.jar' }] },
    observedMods: [], operationLog: []
  }));
  const context = { versionId: 'fabric-1.20.1', minecraftVersion: '1.20.1', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes('/project/example/version')) {
        return { ok: true, json: async () => [{
          id: 'new', version_number: '2.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['1.20.1'],
          files: [{ filename: 'example.jar', primary: true, url: 'https://example.com/broken.jar', hashes: {} }], dependencies: []
        }] };
      }
      if (value.includes('/project/example')) return { ok: true, json: async () => ({ id: 'example', title: 'Example', slug: 'example', project_type: 'mod' }) };
      if (value.includes('broken.jar')) return { ok: false, status: 503 };
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  context.minecraftVersion = '1.21.1';
  context.versionId = 'fabric-loader-0.16.9-1.21.1';
  const result = await engine.syncManagedModsForVersion(context.versionId, {
    adaptToVersion: true,
    allowUnavailableMods: true,
    preserveMods: true,
    refreshDisabledProjects: true
  });
  assert.equal(fs.existsSync(oldLibraryPath), true);
  assert.equal(result.blocked, false);
});

test('version adaptation disables mods without a compatible version and keeps the original file', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-adapt-missing-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const libraryPath = path.join(libraryDir, 'sodium', 'old', 'sodium.jar');
  const targetPath = path.join(modsDir, 'sodium.jar');
  writeFabricJar(libraryPath, 'sodium', '1.0.0', { minecraft: '1.20.1' });
  writeFabricJar(targetPath, 'sodium', '1.0.0', { minecraft: '1.20.1' });
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      AANobbMI: {
        projectId: 'AANobbMI', title: 'Sodium', slug: 'sodium', installationSource: 'manual', versions: {
          '1.20.1': { versionId: 'old', versionNumber: '1.0.0', fileName: 'sodium.jar', libraryPath, sha1: '', dependencies: [] }
        }
      }
    },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: [{ projectId: 'AANobbMI', targetPath, libraryPath, fileName: 'sodium.jar' }] },
    observedMods: [], operationLog: []
  }));
  const context = { versionId: 'fabric-loader-0.16.9-1.21.1', minecraftVersion: '1.21.1', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes('/project/AANobbMI/version')) {
        return { ok: true, json: async () => [{
          id: 'old', version_number: '1.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['1.20.1'],
          files: [{ filename: 'sodium.jar', primary: true, url: 'https://example.com/sodium.jar', hashes: {} }], dependencies: []
        }] };
      }
      if (value.includes('/project/AANobbMI')) return { ok: true, json: async () => ({ id: 'AANobbMI', title: 'Sodium', slug: 'sodium', project_type: 'mod' }) };
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, {
    adaptToVersion: true,
    allowUnavailableMods: true,
    preserveMods: true,
    refreshDisabledProjects: true
  });
  assert.equal(result.blocked, false);
  assert.equal(fs.existsSync(libraryPath), true);
  const mods = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  const sodium = mods.find((entry) => entry.projectId === 'AANobbMI' || /sodium/i.test(entry.name));
  assert.ok(sodium);
  assert.equal(sodium.enabled, false);
  assert.equal(sodium.autoDisabled, true);
  assert.equal(sodium.disabledReason, 'Keine passende Version verfügbar');
});

test('profile adaptation never mutates another profile folder', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-profile-isolation-'));
  const profileA = {
    modsDir: path.join(tempDir, 'a', 'mods'),
    libraryDir: path.join(tempDir, 'a', 'library'),
    stateFile: path.join(tempDir, 'a', 'mods-state.json')
  };
  const profileB = {
    modsDir: path.join(tempDir, 'b', 'mods'),
    libraryDir: path.join(tempDir, 'b', 'library'),
    stateFile: path.join(tempDir, 'b', 'mods-state.json')
  };
  fs.mkdirSync(profileA.modsDir, { recursive: true });
  fs.mkdirSync(profileB.modsDir, { recursive: true });
  const jarA = path.join(profileA.modsDir, 'manual-a.jar');
  const jarB = path.join(profileB.modsDir, 'manual-b.jar');
  writeFabricJar(jarA, 'manual-a', '1.0.0');
  writeFabricJar(jarB, 'manual-b', '1.0.0');
  const contextA = { versionId: 'fabric-a', minecraftVersion: '1.21.1', ...profileA };
  const engineA = createModsEngine({
    configDir: path.join(tempDir, 'a'),
    getActiveModContext: () => contextA,
    getEffectiveSelectedVersionId: () => contextA.versionId,
    getCurrentMinecraftVersion: () => contextA.minecraftVersion,
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); }
  });
  const engineB = createModsEngine({
    configDir: path.join(tempDir, 'b'),
    getActiveModContext: () => ({ versionId: 'fabric-b', minecraftVersion: '1.20.1', ...profileB }),
    getEffectiveSelectedVersionId: () => 'fabric-b',
    getCurrentMinecraftVersion: () => '1.20.1',
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); }
  });

  await engineA.syncManagedModsForVersion(contextA.versionId, {
    adaptToVersion: true,
    allowUnavailableMods: true,
    preserveMods: true
  });
  await engineB.getInstalledMods('fabric-b', { skipManagedSync: true });
  assert.equal(fs.existsSync(jarA), true);
  assert.equal(fs.existsSync(jarB), true);
});

test('hidden-mod restore keeps imported files and restores one verified hidden copy', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-clean-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const resourcepacksDir = path.join(tempDir, 'resourcepacks');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const libraryPath = path.join(libraryDir, 'example', 'v1', 'example.jar');
  const managedPath = path.join(modsDir, 'example.jar');
  const managedDup = path.join(modsDir, 'example-2.jar');
  const importedPath = path.join(modsDir, 'imported-manual.jar');
  const packPath = path.join(resourcepacksDir, 'my-pack.zip');
  writeFabricJar(libraryPath, 'example', '1.0.0');
  fs.mkdirSync(modsDir, { recursive: true });
  fs.copyFileSync(libraryPath, managedPath);
  fs.copyFileSync(libraryPath, managedDup);
  writeFabricJar(importedPath, 'imported-manual', '9.9.9');
  fs.mkdirSync(resourcepacksDir, { recursive: true });
  fs.writeFileSync(packPath, 'pack');
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      example: {
        projectId: 'example', title: 'Example', slug: 'example', installationSource: 'manual', versions: {
          '1.20.1': { versionId: 'v1', versionNumber: '1.0.0', fileName: 'example.jar', libraryPath, sha1: '', dependencies: [] }
        }
      }
    },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: {
      minecraftVersion: '1.20.1',
      files: [
        { projectId: 'example', targetPath: managedPath, libraryPath, fileName: 'example.jar' },
        { projectId: 'example', targetPath: managedDup, libraryPath, fileName: 'example-2.jar' }
      ]
    },
    observedMods: [], operationLog: []
  }));
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => ({ versionId: 'profile-1', minecraftVersion: '1.20.1', modsDir, libraryDir, stateFile, resourcepacksDir }),
    getEffectiveSelectedVersionId: () => 'profile-1',
    getCurrentMinecraftVersion: () => '1.20.1',
    hiddenProjectIds: ['example'],
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); }
  });

  const result = await engine.restoreHiddenModsFromVersionBackup();
  assert.equal(result.success, true);
  assert.equal(fs.existsSync(importedPath), true);
  assert.equal(fs.existsSync(packPath), true);
  assert.equal(fs.existsSync(managedPath) || fs.existsSync(managedDup), true);
  assert.equal(fs.existsSync(managedPath) && fs.existsSync(managedDup), false);
});

test('hidden-mod restore uses only the backup for the active Minecraft version', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hidden-mod-version-backup-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const activeBackupDir = path.join(tempDir, 'backups', '1.20.1', 'hidden-mods');
  const otherBackupDir = path.join(tempDir, 'backups', '1.20.2', 'hidden-mods');
  const activeBackupFile = path.join(activeBackupDir, 'hidden.jar');
  const otherBackupFile = path.join(otherBackupDir, 'hidden.jar');
  writeFabricJar(activeBackupFile, 'hidden', '1.20.1', { minecraft: '1.20.1' });
  writeFabricJar(otherBackupFile, 'hidden', '1.20.2', { minecraft: '1.20.2' });
  const activeSha1 = crypto.createHash('sha1').update(fs.readFileSync(activeBackupFile)).digest('hex');
  fs.writeFileSync(path.join(activeBackupDir, '.x-hidden-mods.json'), JSON.stringify({
    version: 1, minecraftVersion: '1.20.1', files: [{ projectId: 'hidden-project', fileName: 'hidden.jar', sha1: activeSha1 }]
  }));
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      'hidden-project': { projectId: 'hidden-project', installationSource: 'dependency', versions: {} }
    },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: [] }, observedMods: [], operationLog: []
  }));
  const context = {
    versionId: 'profile-1', minecraftVersion: '1.20.1', loader: 'fabric', modsDir, libraryDir,
    stateFile, hiddenModsBackupDir: activeBackupDir
  };
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    fetchImpl: async () => { throw new Error('Hidden backup restore must not access the network.'); }
  });

  const result = await engine.restoreHiddenModsFromVersionBackup();
  const restoredPath = path.join(modsDir, 'hidden.jar');
  assert.equal(result.success, true);
  assert.equal(result.restored, 1);
  assert.equal(fs.existsSync(restoredPath), true);
  assert.equal(fs.readFileSync(restoredPath).equals(fs.readFileSync(activeBackupFile)), true);
  assert.equal(fs.readFileSync(restoredPath).equals(fs.readFileSync(otherBackupFile)), false);
});

test('managed sync downloads a refreshed standard mod for the selected Minecraft version', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-clean-standard-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const oldLibraryPath = path.join(libraryDir, 'required', 'old', 'required.jar');
  const oldTargetPath = path.join(modsDir, 'required.jar');
  const importedPath = path.join(modsDir, 'manual.jar');
  writeFabricJar(oldLibraryPath, 'required', '1.0.0');
  fs.mkdirSync(modsDir, { recursive: true });
  fs.copyFileSync(oldLibraryPath, oldTargetPath);
  writeFabricJar(importedPath, 'manual', '1.0.0', { minecraft: '1.20.1' });
  const importedBytes = fs.readFileSync(importedPath);
  const freshPayload = createStoredZip([
    ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'required', version: '2.0.0' })]
  ]);
  const freshSha1 = crypto.createHash('sha1').update(freshPayload).digest('hex');
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      required: {
        projectId: 'required', title: 'Required Mod', slug: 'required', installationSource: 'manual', versions: {
          '1.20.1': { versionId: 'old', versionNumber: '1.0.0', fileName: 'required.jar', libraryPath: oldLibraryPath, sha1: '', dependencies: [] }
        }
      }
    },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: [{ projectId: 'required', targetPath: oldTargetPath, libraryPath: oldLibraryPath, fileName: 'required.jar', minecraftVersion: '1.20.1' }] },
    observedMods: [], operationLog: []
  }));
  const context = { type: 'global', versionId: 'profile-1', minecraftVersion: '1.20.1', loader: 'fabric', modsDir, libraryDir, stateFile };
  let downloadCount = 0;
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    requiredManagedProjectIds: ['required'],
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes('/project/required/version')) return { ok: true, json: async () => [{
        id: 'fresh', version_number: '2.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['1.20.1'],
        files: [{ filename: 'required.jar', primary: true, url: 'https://example.com/fresh-required.jar', hashes: { sha1: freshSha1 } }], dependencies: []
      }] };
      if (value.includes('/project/required')) return { ok: true, json: async () => ({ id: 'required', title: 'Required Mod', slug: 'required', project_type: 'mod' }) };
      if (value.includes('fresh-required.jar')) {
        downloadCount += 1;
        return { ok: true, arrayBuffer: async () => freshPayload };
      }
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  const result = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    refreshProjects: new Set(['required'])
  });
  const savedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(result.synced > 0, true);
  assert.equal(downloadCount, 1);
  const disabledImportedPath = path.join(modsDir, '.x-disabled-mods', 'manual.jar');
  assert.equal(fs.existsSync(disabledImportedPath), false);
  assert.equal(fs.readFileSync(importedPath).equals(importedBytes), true);
  assert.equal(fs.readFileSync(oldTargetPath).equals(freshPayload), true);
  assert.equal(savedState.projects.required.versions['1.20.1'].versionNumber, '2.0.0');
  assert.deepEqual(savedState.pendingStandardMods, []);
});

test('unavailable standard mods are remembered and installed by the startup retry once published', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-clean-pending-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const context = { versionId: 'profile-1', minecraftVersion: '1.20.1', loader: 'fabric', modsDir, libraryDir, stateFile };
  const payload = createStoredZip([
    ['fabric.mod.json', JSON.stringify({ schemaVersion: 1, id: 'required', version: '1.0.0' })]
  ]);
  const sha1 = crypto.createHash('sha1').update(payload).digest('hex');
  let published = false;
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    requiredManagedProjectIds: ['required'],
    fetchImpl: async (url) => {
      const value = String(url);
      if (value.includes('/project/required/version')) return { ok: true, json: async () => published ? [{
        id: 'published', version_number: '1.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['1.20.1'],
        files: [{ filename: 'required.jar', primary: true, url: 'https://example.com/published-required.jar', hashes: { sha1 } }], dependencies: []
      }] : [] };
      if (value.includes('/project/required')) return { ok: true, json: async () => ({ id: 'required', title: 'Required Mod', slug: 'required', project_type: 'mod' }) };
      if (value.includes('published-required.jar')) return { ok: true, arrayBuffer: async () => payload };
      throw new Error(`Unexpected URL: ${value}`);
    }
  });

  const cleanResult = await engine.syncManagedModsForVersion(context.versionId, {
    modContext: context,
    refreshProjects: new Set(['required']),
    allowUnavailableMods: true
  });
  let savedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(cleanResult.synced, 0);
  assert.equal(cleanResult.pendingStandardMods.length, 1);
  assert.equal(savedState.pendingStandardMods[0].projectId, 'required');
  assert.deepEqual(savedState.autoDisabledProjects, []);
  assert.equal(fs.existsSync(path.join(modsDir, 'required.jar')), false);

  published = true;
  const startupResult = await engine.retryPendingStandardMods(context.versionId, { modContext: context });
  savedState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(startupResult.checked, 1);
  assert.equal(startupResult.installed, 1);
  assert.equal(fs.existsSync(path.join(modsDir, 'required.jar')), true);
  assert.deepEqual(savedState.pendingStandardMods, []);
});

test('an interrupted Clean is cancelled and legacy Clean-pending entries are not resumed', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-clean-cancelled-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const statusDir = path.join(tempDir, 'status');
  fs.mkdirSync(statusDir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: { required: { projectId: 'required', versions: {} } },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    pendingStandardMods: [{
      projectId: 'required', minecraftVersion: '1.20.1',
      reason: 'Neuinstallation durch Clean ausstehend.', checkedAt: new Date().toISOString()
    }],
    activeSync: { minecraftVersion: '1.20.1', files: [] }, observedMods: [], operationLog: []
  }));
  const context = { type: 'global', versionId: 'profile-1', minecraftVersion: '1.20.1', loader: 'fabric', modsDir, libraryDir, stateFile };
  const statusKey = crypto.createHash('sha1').update(path.resolve(modsDir).toLowerCase()).digest('hex').slice(0, 16);
  const statusPath = path.join(statusDir, `mods-${statusKey}.json`);
  fs.writeFileSync(statusPath, JSON.stringify({
    version: 1,
    Operation: 'Clean',
    Status: 'Interrupted',
    Retryable: true,
    UpdatedAt: new Date().toISOString(),
    Context: context
  }));
  let fetchCount = 0;
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    requiredManagedProjectIds: ['required'],
    fetchImpl: async () => {
      fetchCount += 1;
      throw new Error('Interrupted Clean must not access the network.');
    }
  });

  const recoveries = await engine.resumeIncompleteOperations();
  const retry = await engine.retryPendingStandardMods(context.versionId, { modContext: context });
  const savedStatus = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  assert.deepEqual(recoveries, []);
  assert.equal(retry.checked, 0);
  assert.equal(fetchCount, 0);
  assert.equal(savedStatus.Status, 'Cancelled');
  assert.equal(savedStatus.Retryable, false);
});

test('custom-profile managed mods and dependencies stay visible after an interrupted sync', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-hidden-recovery-'));
  const modsDir = path.join(tempDir, 'mods');
  const libraryDir = path.join(tempDir, 'library');
  const stateFile = path.join(tempDir, 'mods-state.json');
  const emfPath = path.join(modsDir, 'entity_model_features.jar');
  const placeholderPath = path.join(modsDir, 'placeholder-api.jar');
  const placeholderLibraryPath = path.join(libraryDir, 'placeholder', 'v1', 'placeholder-api.jar');
  writeFabricJar(emfPath, 'entity_model_features', '3.3.6');
  writeFabricJar(placeholderPath, 'placeholder-api', '1.0.0');
  fs.mkdirSync(path.dirname(placeholderLibraryPath), { recursive: true });
  fs.copyFileSync(placeholderPath, placeholderLibraryPath);
  const placeholderSha1 = crypto.createHash('sha1').update(fs.readFileSync(placeholderPath)).digest('hex');
  fs.writeFileSync(stateFile, JSON.stringify({
    version: 1,
    projects: {
      placeholder: {
        projectId: 'placeholder', title: 'Placeholder API', slug: 'placeholder-api', installationSource: 'dependency',
        versions: { '1.20.1': { versionId: 'v1', versionNumber: '1.0.0', fileName: 'placeholder-api.jar', libraryPath: placeholderLibraryPath, sha1: placeholderSha1, dependencies: [] } }
      }
    },
    disabledProjects: [], autoDisabledProjects: [], disabledProjectReasons: {},
    activeSync: { minecraftVersion: '1.20.1', files: [] }, observedMods: [], operationLog: []
  }));
  const context = { type: 'pack', versionId: 'profile-1', minecraftVersion: '1.20.1', loader: 'fabric', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({
    configDir: tempDir,
    getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId,
    getCurrentMinecraftVersion: () => context.minecraftVersion,
    requiredManagedProjectIds: ['emf-project'],
    hiddenProjectIds: ['emf-project'],
    knownFabricModProjectIds: { entity_model_features: 'emf-project' },
    fetchImpl: async (url) => { throw new Error(`Unexpected URL: ${url}`); }
  });

  const mods = await engine.getInstalledMods(context.versionId, { skipManagedSync: true });
  const emf = mods.find((entry) => entry.projectId === 'emf-project');
  const placeholder = mods.find((entry) => entry.projectId === 'placeholder');
  assert.ok(emf);
  assert.equal(emf.managed, true);
  assert.equal(emf.hiddenInModsTab, false);
  assert.equal(emf.sourceLabel, 'Modrinth');
  assert.ok(placeholder);
  assert.equal(placeholder.managed, true);
  assert.equal(placeholder.hiddenInModsTab, false);
  assert.equal(placeholder.sourceLabel, 'Modrinth');
});

for (const [from, to] of [['1.20.1', '1.21.1'], ['1.21.1', '1.20.1']]) {
  test(`profile migration ${from} -> ${to} replaces the mod without resolving dependencies of its incompatible old build`, async t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-migration-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const modsDir = path.join(directory, 'mods'), libraryDir = path.join(directory, 'library');
    const stateFile = path.join(directory, 'mods-state.json');
    const oldLibrary = path.join(libraryDir, 'old.jar'), oldTarget = path.join(modsDir, 'example.jar');
    writeFabricJar(oldLibrary, 'example', '1.0.0', { minecraft: from, obsolete_dependency: '>=99' });
    writeFabricJar(oldTarget, 'example', '1.0.0', { minecraft: from, obsolete_dependency: '>=99' });
    fs.writeFileSync(stateFile, JSON.stringify({ version: 1, projects: { example: {
      projectId: 'example', title: 'Example', installationSource: 'manual', versions: {
        [from]: { versionId: 'old', versionNumber: '1.0.0', libraryPath: oldLibrary, fileName: 'example.jar', dependencies: [] }
      }
    } }, disabledProjects: [], autoDisabledProjects: [], activeSync: { minecraftVersion: from,
      files: [{ projectId: 'example', targetPath: oldTarget, libraryPath: oldLibrary, fileName: 'example.jar' }] } }));
    const context = { type: 'pack', versionId: `fabric-loader-0.19.5-${to}`, minecraftVersion: to,
      loader: 'fabric', loaderVersion: '0.19.5', modsDir, libraryDir, stateFile };
    const payload = createStoredZip([['fabric.mod.json', JSON.stringify({ id: 'example', version: '2.0.0', depends: { minecraft: to } })]]);
    let obsoleteRequests = 0;
    const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
      getEffectiveSelectedVersionId: () => context.versionId, getCurrentMinecraftVersion: () => to,
      fetchImpl: async url => {
        const value = String(url);
        if (value.includes('obsolete_dependency')) { obsoleteRequests++; throw new Error('old dependency must not be resolved'); }
        if (value.endsWith('/project/example/version')) return { ok: true, json: async () => [{ id: 'new', version_number: '2.0.0', version_type: 'release', loaders: ['fabric'], game_versions: [to], files: [{ filename: 'example.jar', primary: true, url: 'https://example.com/new.jar', hashes: {} }], dependencies: [] }] };
        if (value.endsWith('/project/example')) return { ok: true, json: async () => ({ id: 'example', title: 'Example', project_type: 'mod' }) };
        if (value === 'https://example.com/new.jar') return { ok: true, arrayBuffer: async () => payload };
        throw new Error(`Unexpected URL: ${value}`);
      }
    });
    const result = await engine.syncManagedModsForVersion(context.versionId, { adaptToVersion: true, preserveMods: true, refreshDisabledProjects: true, allowUnavailableMods: true });
    assert.equal(result.blocked, false, result.blockedReason);
    assert.equal(obsoleteRequests, 0);
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(state.projects.example.versions[to].versionId, 'new');
    assert.ok(state.projects.example.versions[from], 'old version remains cached for downgrades');
    assert.ok(state.activeSync.files.some(file => file.projectId === 'example' && file.minecraftVersion === to), JSON.stringify({ files: state.activeSync.files, warnings: result.warnings }));
  });
}

test('version migration checkpoints each committed mod and silently resumes the same failed mod across restarts', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-resume-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods'), libraryDir = path.join(directory, 'library');
  const stateFile = path.join(directory, 'mods-state.json');
  const context = { type: 'pack', packId: 'test', name: 'Test', versionId: 'fabric-loader-0.19.5-26.3', minecraftVersion: '26.3', loader: 'fabric', loaderVersion: '0.19.5', modsDir, libraryDir, stateFile };
  const projects = {}, oldFiles = [];
  for (const id of ['alpha', 'beta', 'gamma']) {
    const libraryPath = path.join(libraryDir, id, 'old.jar'), targetPath = path.join(modsDir, `${id}.jar`);
    writeFabricJar(libraryPath, id, '1.0.0', { minecraft: '26.2' });
    writeFabricJar(targetPath, id, '1.0.0', { minecraft: '26.2' });
    projects[id] = { projectId: id, title: `Mod ${id}`, installationSource: 'manual', versions: {
      '26.2': { versionId: 'old', versionNumber: '1.0.0', libraryPath, fileName: `${id}.jar`, dependencies: [] }
    } };
    oldFiles.push({ projectId: id, libraryPath, targetPath, fileName: `${id}.jar`, minecraftVersion: '26.2' });
  }
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, projects, disabledProjects: [], autoDisabledProjects: [], activeSync: { minecraftVersion: '26.2', files: oldFiles } }));
  const downloads = { alpha: 0, beta: 0, gamma: 0 };
  let releaseMetadata, metadataTimedOut = false, gammaMetadataRequests = 0;
  const slowMetadata = new Promise(resolve => { releaseMetadata = resolve; });
  const metadataTimer = setTimeout(() => { metadataTimedOut = true; releaseMetadata(); }, 2000);
  t.after(() => { clearTimeout(metadataTimer); releaseMetadata(); });
  let betaFailures = 2, progressEvents = 0, engine;
  const options = { configDir: directory, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId, getCurrentMinecraftVersion: () => '26.3',
    onOperationProgress() { progressEvents++; },
    fetchImpl: async url => {
      const value = String(url);
      const match = value.match(/\/project\/(alpha|beta|gamma)(\/version)?$/);
      if (match) {
        const id = match[1];
        if (id === 'gamma' && match[2]) { gammaMetadataRequests++; await slowMetadata; }
        return { ok: true, json: async () => match[2] ? [{ id: `${id}-new`, version_number: '2.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['26.3'], files: [{ filename: `${id}.jar`, primary: true, url: `https://example.com/${id}.jar`, hashes: {} }], dependencies: [] }] : { id, title: `Mod ${id}`, project_type: 'mod' } };
      }
      const id = value.match(/example.com\/(alpha|beta|gamma)\.jar$/)?.[1];
      if (!id) throw new Error(`Unexpected URL: ${value}`);
      downloads[id]++;
      if (id === 'alpha') { clearTimeout(metadataTimer); releaseMetadata(); }
      assert.equal(engine.isVersionChangeActive(), true);
      if (id === 'beta' && betaFailures-- > 0) throw new Error('simulated interrupted download');
      const payload = createStoredZip([['fabric.mod.json', JSON.stringify({ id, version: '2.0.0', depends: { minecraft: '26.3' } })]]);
      return { ok: true, arrayBuffer: async () => payload };
    }
  };
  const journal = () => JSON.parse(fs.readFileSync(path.join(modsDir, '.x-launcher-operation.json'), 'utf8'));
  engine = createModsEngine(options);
  await assert.rejects(engine.syncManagedModsForVersion(context.versionId, { adaptToVersion: true, preserveMods: true, allowUnavailableMods: true, refreshDisabledProjects: true }));
  assert.equal(engine.isVersionChangeActive(), false);
  assert.equal(journal().Retryable, true);
  assert.equal(journal().CurrentProjectId, 'beta');
  assert.deepEqual(journal().MigrationQueue.map(item => item.state), ['done', 'pending', 'pending']);
  assert.equal(journal().MigrationQueue[1].name, 'Mod beta');
  assert.equal(downloads.alpha, 1);
  assert.equal(downloads.gamma, 0);
  assert.equal(metadataTimedOut, false, 'first mod must install before unrelated slow metadata finishes');
  assert.equal(gammaMetadataRequests, 1, 'prefetch and installer share API requests');
  progressEvents = 0;
  engine = createModsEngine(options);
  let resumed = await engine.resumeIncompleteOperations({ versionChangesOnly: true });
  assert.equal(resumed[0].success, false);
  assert.equal(journal().OriginalOperation, 'VersionChange');
  assert.equal(journal().CurrentProjectId, 'beta');
  assert.equal(progressEvents, 0, 'recovery must remain silent');
  engine = createModsEngine(options);
  resumed = await engine.resumeIncompleteOperations({ versionChangesOnly: true });
  assert.equal(resumed[0].success, true, resumed[0].error);
  assert.equal(journal().Status, 'Finished');
  assert.deepEqual(downloads, { alpha: 1, beta: 3, gamma: 1 });
  assert.equal(progressEvents, 0);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  for (const id of ['alpha', 'beta', 'gamma']) assert.ok(state.activeSync.files.some(file => file.projectId === id && file.minecraftVersion === '26.3'));
});

test('a process killed between moving the old JAR and activating its replacement resumes without losing the mod', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-kill-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods'), libraryDir = path.join(directory, 'library');
  const stateFile = path.join(directory, 'mods-state.json');
  const libraryPath = path.join(libraryDir, 'old.jar'), targetPath = path.join(modsDir, 'alpha.jar');
  writeFabricJar(libraryPath, 'alpha', '1.0.0', { minecraft: '26.2' });
  writeFabricJar(targetPath, 'alpha', '1.0.0', { minecraft: '26.2' });
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, projects: { alpha: {
    projectId: 'alpha', title: 'Alpha', installationSource: 'manual', versions: {
      '26.2': { versionId: 'old', versionNumber: '1.0.0', libraryPath, fileName: 'alpha.jar', dependencies: [] }
    }
  } }, disabledProjects: [], autoDisabledProjects: [],
    activeSync: { minecraftVersion: '26.2', files: [{ projectId: 'alpha', targetPath, libraryPath, fileName: 'alpha.jar', minecraftVersion: '26.2' }] },
    observedMods: [{ path: targetPath, identity: 'mod:alpha', projectId: 'alpha', fileName: 'alpha.jar' }]
  }));
  const context = { type: 'pack', packId: 'test', versionId: 'fabric-loader-0.19.5-26.3', minecraftVersion: '26.3', loader: 'fabric', loaderVersion: '0.19.5', modsDir, libraryDir, stateFile };
  const payload = createStoredZip([['fabric.mod.json', JSON.stringify({ id: 'alpha', version: '2.0.0', depends: { minecraft: '26.3' } })]]);
  const childFile = path.join(directory, 'kill-during-replace.cjs');
  fs.writeFileSync(childFile, `
    const fs = require('node:fs');
    const context = ${JSON.stringify(context)};
    const rename = fs.renameSync;
    fs.renameSync = function(source, target) {
      if (String(source).includes('.x-launcher-staging') && target === context.modsDir + require('node:path').sep + 'alpha.jar') process.exit(77);
      return rename.apply(this, arguments);
    };
    const engine = require(${JSON.stringify(require.resolve('../src/core/mods-engine'))})({
      configDir: ${JSON.stringify(directory)}, getActiveModContext: () => context,
      getEffectiveSelectedVersionId: () => context.versionId, getCurrentMinecraftVersion: () => '26.3',
      fetchImpl: async url => {
        const value = String(url);
        if (value.endsWith('/project/alpha/version')) return { ok: true, json: async () => [{ id: 'new', version_number: '2.0.0', version_type: 'release', loaders: ['fabric'], game_versions: ['26.3'], files: [{ filename: 'alpha.jar', primary: true, url: 'https://example.com/alpha.jar', hashes: {} }], dependencies: [] }] };
        if (value.endsWith('/project/alpha')) return { ok: true, json: async () => ({ id: 'alpha', title: 'Alpha', project_type: 'mod' }) };
        if (value === 'https://example.com/alpha.jar') return { ok: true, arrayBuffer: async () => Buffer.from('${payload.toString('base64')}', 'base64') };
        throw new Error(value);
      }
    });
    engine.syncManagedModsForVersion(context.versionId, { adaptToVersion: true, preserveMods: true, allowUnavailableMods: true }).then(() => process.exit(1), error => { console.error(error); process.exit(2); });
  `);
  const child = require('node:child_process').spawnSync(process.execPath, [childFile], { timeout: 10000, encoding: 'utf8', windowsHide: true });
  assert.equal(child.status, 77, child.stderr);
  assert.equal(fs.existsSync(targetPath), false, 'the old JAR was moved before the process was killed');
  let networkCalls = 0;
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId, getCurrentMinecraftVersion: () => '26.3',
    fetchImpl: async () => { networkCalls++; throw new Error('cached replacement must be reused'); }
  });
  const recoveries = await engine.resumeIncompleteOperations({ versionChangesOnly: true });
  assert.equal(recoveries[0].success, true, recoveries[0].error);
  assert.equal(networkCalls, 0);
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.ok(state.projects.alpha);
  const active = state.activeSync.files.find(entry => entry.projectId === 'alpha');
  assert.ok(active && fs.existsSync(active.targetPath));
  const manifest = JSON.parse(require('../src/core/zip-entry-reader').readZipEntry(active.targetPath, 'fabric.mod.json'));
  assert.equal(manifest.version, '2.0.0');
  assert.equal(JSON.parse(fs.readFileSync(path.join(modsDir, '.x-launcher-operation.json'), 'utf8')).Status, 'Finished');
});

test('launch repairs protected mod duplicates from a downgrade and restores a falsely disabled cached dependency', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'downgrade-launch-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modsDir = path.join(directory, 'mods'), libraryDir = path.join(directory, 'library');
  const stateFile = path.join(directory, 'mods-state.json');
  const projects = {}, files = [], paths = {};
  for (const id of ['controlling', 'searchables']) {
    projects[id] = { projectId: id, title: id, versions: {} };
    for (const version of ['26.2', '26.3']) {
      const fileName = `${id}-${version}.jar`, libraryPath = path.join(libraryDir, fileName), targetPath = path.join(modsDir, fileName);
      const modVersion = id === 'searchables' ? version === '26.2' ? '1.0.1' : '1.0.2' : version;
      const depends = { minecraft: version, ...(id === 'controlling' ? { searchables: version === '26.2' ? '>=1.0.1' : '>=1.0.2' } : {}) };
      writeFabricJar(libraryPath, id, modVersion, depends);
      if (!(id === 'searchables' && version === '26.2')) writeFabricJar(targetPath, id, modVersion, depends);
      const sha1 = crypto.createHash('sha1').update(fs.readFileSync(libraryPath)).digest('hex');
      projects[id].versions[version] = { versionId: `${id}-${version}`, versionNumber: modVersion, gameVersions: [version], libraryPath, fileName, sha1, dependencies: [] };
      files.push({ projectId: id, minecraftVersion: version, targetPath, libraryPath, fileName, sha1 });
      paths[`${id}-${version}`] = targetPath;
    }
  }
  fs.writeFileSync(stateFile, JSON.stringify({ version: 1, projects, activeSync: { minecraftVersion: '26.2', files }, disabledProjects: [], autoDisabledProjects: ['searchables'], disabledProjectReasons: { searchables: { reason: 'Keine passende Version' } } }));
  const context = { type: 'standard', versionId: 'fabric-loader-0.20.1-26.2', minecraftVersion: '26.2', loader: 'fabric', loaderVersion: '0.20.1', modsDir, libraryDir, stateFile };
  const engine = createModsEngine({ configDir: directory, getActiveModContext: () => context,
    getEffectiveSelectedVersionId: () => context.versionId, getCurrentMinecraftVersion: () => '26.2',
    requiredManagedProjectIds: ['controlling', 'searchables'], launchRequiredManagedProjectIds: [],
    modrinthProjectIdAliases: { searchables: 'searchables' },
    fetchImpl: async url => {
      if (String(url).endsWith('/project/searchables')) return { ok: true, json: async () => ({ id: 'searchables', title: 'Searchables', project_type: 'mod' }) };
      throw new Error(`Cached mod must not be downloaded again: ${url}`);
    }
  });
  const result = await engine.syncManagedModsForVersion(context.versionId, { launchPreflight: true });
  assert.equal(result.blocked, false, result.blockedReason);
  for (const id of ['controlling', 'searchables']) {
    assert.equal(fs.existsSync(paths[`${id}-26.2`]), true);
    assert.equal(fs.existsSync(paths[`${id}-26.3`]), false);
  }
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.autoDisabledProjects.includes('searchables'), false);
  assert.equal(state.activeSync.files.filter(file => file.projectId === 'controlling').length, 1);
  assert.equal(state.activeSync.files.filter(file => file.projectId === 'searchables').length, 1);
});
