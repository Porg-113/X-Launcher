'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');
const root = path.join(__dirname, '..');
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function referenceWorld(version, seed, verify) {
  const minecraft = path.join(process.env.APPDATA || '', '.minecraft');
  const metadata = JSON.parse(fs.readFileSync(path.join(minecraft, 'versions', version, `${version}.json`), 'utf8'));
  const classpath = [path.join(root, 'assets', 'required-mods', `x-launcher-menu-${version}.jar`), path.join(minecraft, 'versions', version, `${version}.jar`),
    ...metadata.libraries.map(library => library.downloads?.artifact?.path && path.join(minecraft, 'libraries', library.downloads.artifact.path)).filter(file => file && fs.existsSync(file))];
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-client-seed-test-'));
  let child;
  let exited;
  try {
    fs.writeFileSync(path.join(directory, 'eula.txt'), 'eula=true\n');
    fs.writeFileSync(path.join(directory, 'server.properties'), `level-seed=${seed}\nserver-ip=127.0.0.1\nserver-port=0\nonline-mode=false\nmax-players=0\nview-distance=2\nsimulation-distance=2\npause-when-empty-seconds=0\nmax-tick-time=-1\n`);
    const log = fs.openSync(path.join(directory, 'worker.log'), 'w');
    child = spawn('java', ['-Xmx1024M', '--add-opens=java.base/java.lang=ALL-UNNAMED', '-cp', classpath.join(path.delimiter), 'dev.xlauncher.client.SeedXrayWorker', directory, String(process.pid)], { cwd: directory, stdio: ['ignore', log, log], windowsHide: true });
    fs.closeSync(log);
    exited = new Promise(resolve => child.on('exit', code => resolve(code)));
    async function waitFor(file) {
      const deadline = Date.now() + 180000;
      while (!fs.existsSync(path.join(directory, file))) {
        assert.equal(child.exitCode, null, fs.readFileSync(path.join(directory, 'worker.log'), 'utf8').slice(-5000));
        assert.ok(Date.now() < deadline, `Timed out waiting for ${file}`);
        await delay(100);
      }
    }
    await waitFor('ready');
    assert.equal(fs.readFileSync(path.join(directory, 'ready'), 'utf8').trim(), seed, 'Reference world must use the exact entered seed without rounding');
    async function scan(dimension, x, z) {
      fs.rmSync(path.join(directory, 'response'), { force: true });
      const request = Buffer.alloc(12);
      request.writeInt32BE(dimension, 0); request.writeInt32BE(x, 4); request.writeInt32BE(z, 8);
      fs.writeFileSync(path.join(directory, 'request.tmp'), request);
      fs.renameSync(path.join(directory, 'request.tmp'), path.join(directory, 'request'));
      await waitFor('response');
      const bytes = fs.readFileSync(path.join(directory, 'response'));
      assert.equal(bytes.length % 13, 0);
      const ores = [];
      for (let i = 0; i < bytes.length; i += 13) {
        const ore = { x: bytes.readInt32BE(i), y: bytes.readInt32BE(i + 4), z: bytes.readInt32BE(i + 8), type: bytes[i + 12] };
        assert.equal(ore.x >> 4, x); assert.equal(ore.z >> 4, z); assert.ok(ore.type < 18);
        ores.push(ore);
      }
      return ores;
    }
    const result = await verify(scan);
    fs.writeFileSync(path.join(directory, 'stop'), '');
    const code = await Promise.race([exited, delay(15000).then(() => 'timeout')]);
    assert.equal(code, 0);
    return result;
  } finally {
    if (child && child.exitCode === null) { child.kill(); await Promise.race([exited, delay(5000)]); }
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('x-client-seed-test-'));
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('vanilla seed workers generate repeatable dimension-specific ores in both supported versions', { timeout: 240000 }, async t => {
  if (spawnSync('java', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const minecraft = path.join(process.env.APPDATA || '', '.minecraft');
  for (const version of ['26.2', '26.3']) {
    if (!fs.existsSync(path.join(minecraft, 'versions', version, `${version}.json`))) return t.skip('Installed Minecraft versions required');
    if (!fs.existsSync(path.join(root, 'assets', 'required-mods', `x-launcher-menu-${version}.jar`))) return t.skip('Build X Client first');
  }
  let previous;
  for (const version of ['26.2', '26.3']) {
    const ores = await referenceWorld(version, '6608149111735331168', async scan => {
      const overworld = await scan(0, 0, 0);
      assert.ok(overworld.length > 0);
      assert.ok(overworld.some(ore => ore.type >= 10), "Deepslate must remain a distinct generated variant");
      assert.ok(overworld.some(ore => ore.type < 10), "Ordinary ores must retain their own variants");
      assert.deepEqual(await scan(0, 0, 0), overworld, 'Same chunk must retain the same seed geometry');
      const distant = await scan(0, 100, -80);
      for (let z = -81; z <= -79; z++) for (let x = 99; x <= 101; x++) await scan(0, x, z);
      assert.deepEqual(await scan(0, 100, -80), distant, 'Ore positions must remain stable after adjacent chunks finish generating');
      const negative = await scan(0, -1, -1); assert.ok(negative.length > 0);
      const nether = await scan(1, 0, 0); assert.ok(nether.length > 0);
      assert.ok(nether.every(ore => [2, 7, 9].includes(ore.type)), 'Nether must use Nether generation');
      assert.deepEqual(await scan(2, 0, 0), [], 'Vanilla End does not generate ores');
      return overworld;
    });
    if (version === '26.3') previous = ores;
  }
  const changed = await referenceWorld('26.3', '987654321', scan => scan(0, 0, 0));
  assert.notDeepEqual(changed, previous, 'Changing seed must change the actual generated geometry');
});
