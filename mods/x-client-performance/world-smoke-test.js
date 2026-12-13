'use strict';
// Generates an isolated flat world with vanilla, then benchmarks a real Fabric world.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { root, minecraft, classpath, argfile } = require('./build');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const version = process.argv[2] || '26.2';
  const work = fs.mkdtempSync(path.join(root, `build/world-fixture-${version}-`));
  fs.writeFileSync(path.join(work, 'eula.txt'), 'eula=true\n');
  fs.writeFileSync(path.join(work, 'server.properties'), 'level-seed=12345\nlevel-type=minecraft:flat\ngenerate-structures=false\nserver-ip=127.0.0.1\nserver-port=0\nonline-mode=false\nview-distance=3\nsimulation-distance=2\nmax-tick-time=-1\npause-when-empty-seconds=0\n');
  const cp = [path.resolve(root, '../../assets/required-mods', `x-launcher-menu-${version}.jar`), ...classpath(version)];
  const log = fs.openSync(path.join(work, 'worker.log'), 'w');
  const child = spawn('java', [argfile(path.join(work, 'worker.args'), ['-Xmx1024M', '--add-opens=java.base/java.lang=ALL-UNNAMED', '-cp', cp.join(path.delimiter), 'dev.xlauncher.client.SeedXrayWorker', work, String(process.pid)])], { cwd: work, windowsHide: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  const exited = new Promise(resolve => child.once('exit', resolve));
  try {
    const deadline = Date.now() + 180000;
    while (!fs.existsSync(path.join(work, 'ready'))) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(fs.readFileSync(path.join(work, 'worker.log'), 'utf8').slice(-7000));
      await delay(200);
    }
    fs.writeFileSync(path.join(work, 'stop'), '');
    const code = await exited;
    if (code !== 0) throw new Error(`World generation failed: ${code}`);
  } finally { if (child.exitCode === null) child.kill(); }
  console.log(`Generated isolated ${version} flat world: ${work}`);
  fs.writeFileSync(path.join(root, `build/world-fixture-${version}-latest.txt`), path.join(work, 'world'));
  if (process.env.XCLIENT_PREPARE_WORLD_ONLY === 'true') return;
  const result = spawnSync(process.execPath, [path.join(root, 'smoke-test.js'), version], {
    cwd: root, stdio: 'inherit', windowsHide: true,
    env: { ...process.env, XCLIENT_WORLD_FIXTURE: path.join(work, 'world') }
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`World test failed: ${result.status}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
