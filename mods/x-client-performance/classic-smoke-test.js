'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { root, supported, modern, classpath, run, argfile } = require('./build');
const mappings = require('./port-mappings');
const { prepareRuntime } = require('./prepare-runtime');
(async () => {
  for (const version of process.argv.slice(2)) {
    assert(supported.includes(version) && !modern.includes(version));
    await prepareRuntime(version);
    const port = mappings(version);
    const jar = path.join(root, 'dist', `x-client-performance-1.1.0-mc${version}.jar`);
    assert(fs.existsSync(jar), 'Build this port first');
    const work = fs.mkdtempSync(path.join(root, 'build', `classic-smoke-${version}-`));
    const game = path.join(work, 'game'), classes = path.join(work, 'classes');
    fs.mkdirSync(classes, { recursive: true });
    fs.mkdirSync(path.join(game, 'mods'), { recursive: true });
    fs.mkdirSync(path.join(game, 'config'), { recursive: true });
    fs.copyFileSync(jar, path.join(game, 'mods', path.basename(jar)));
    fs.writeFileSync(path.join(game, 'config/x-client-performance.json'), JSON.stringify({ enabled: true, telemetry: true, benchmark: true, benchmarkPhaseSeconds: 5, monitorSync: true }));
    fs.writeFileSync(path.join(game, 'options.txt'), 'enableVsync:false\nmaxFps:260\npauseOnLostFocus:false\n');
    const source = path.join(work, 'SmokeMixin.java');
    fs.writeFileSync(source, `package dev.xclient.smoke;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
@Mixin(targets="${port.client.replace(/\//g, '.')}",remap=false)
public abstract class SmokeMixin {
 @Unique private long smoke$start;
 @Inject(method="${port.frame.name}${port.frame.desc}",at=@At("HEAD"))
 private void smoke$hide(CallbackInfo ci) {
  if(smoke$start==0) { smoke$start=System.nanoTime(); org.lwjgl.glfw.GLFW.glfwHideWindow(org.lwjgl.glfw.GLFW.glfwGetCurrentContext()); }
 }
 @Inject(method="${port.frame.name}${port.frame.desc}",at=@At("RETURN"))
 private void smoke$stop(CallbackInfo ci) throws Exception {
  if(System.nanoTime()-smoke$start>28_000_000_000L) {
   java.nio.file.Files.write(java.nio.file.Paths.get("smoke-passed.txt"), "classic render lifecycle passed".getBytes("UTF-8"));
   org.lwjgl.glfw.GLFW.glfwSetWindowShouldClose(org.lwjgl.glfw.GLFW.glfwGetCurrentContext(),true);
  }
 }
}`);
    const cp = classpath(version, true);
    run('javac', [argfile(path.join(work, 'compile.args'), ['--release', '8', '-Xlint:-options', '-proc:none', '-cp', cp.join(path.delimiter), '-d', classes, source])]);
    fs.writeFileSync(path.join(classes, 'fabric.mod.json'), JSON.stringify({ schemaVersion: 1, id: 'x-performance-smoke', version: '1.1.0', environment: 'client', mixins: ['smoke.mixins.json'] }));
    fs.writeFileSync(path.join(classes, 'smoke.mixins.json'), JSON.stringify({ required: true, package: 'dev.xclient.smoke', compatibilityLevel: 'JAVA_8', client: ['SmokeMixin'], injectors: { defaultRequire: 1 } }));
    run('jar', ['--create', '--file', path.join(game, 'mods/smoke-test.jar'), '-C', classes, '.']);
    const metadata = JSON.parse(fs.readFileSync(path.join(root, 'build/ports', version, 'minecraft.json'), 'utf8'));
    const args = ['-Xmx1536M', '--enable-native-access=ALL-UNNAMED', '-Dfabric.log.level=info',
      '--add-opens=java.base/java.nio=ALL-UNNAMED', '-cp', cp.join(path.delimiter),
      'net.fabricmc.loader.impl.launch.knot.KnotClient', '--version', version, '--gameDir', game,
      '--assetsDir', path.join(root, 'build/runtime-assets'), '--assetIndex', metadata.assetIndex.id,
      '--username', 'PerformanceTest', '--uuid', '00000000000040008000000000000001', '--accessToken', '0',
      '--userType', 'msa', '--versionType', 'release', '--width', '640', '--height', '360'];
    console.log(`Testing classic Fabric ${version}; isolated logs: ${work}`);
    const output = fs.openSync(path.join(work, 'client-output.log'), 'w');
    const result = spawnSync('java', [argfile(path.join(work, 'launch.args'), args)], {
      cwd: game, stdio: ['ignore', output, output], windowsHide: true, timeout: 120000
    });
    fs.closeSync(output);
    const log = fs.readFileSync(path.join(work, 'client-output.log'), 'utf8');
    if (result.error || result.status !== 0 || !fs.existsSync(path.join(game, 'smoke-passed.txt'))) {
      console.error(log.slice(-18000)); throw result.error || new Error(`Classic ${version} client failed: ${result.status}`);
    }
    assert(!/Native scheduling disabled|Performance backend unavailable|Could not restore configured VSync|Mixin apply.*failed|InjectionError/.test(log));
    const csv = fs.readdirSync(path.join(game, 'logs')).find(name => /^x-client-performance-.*\.csv$/.test(name));
    assert(csv, 'No native backend telemetry');
    const rows = fs.readFileSync(path.join(game, 'logs', csv), 'utf8').trim().split(/\r?\n/).slice(1).map(line => line.split(','));
    for (const mode of ['observe', 'native-sync']) assert(rows.some(row => row[1] === mode && Number(row[3]) > 0 && Number(row[6]) > 0), `Missing working ${mode} interval`);
    require('./validation-proof')(path.join(game, 'mods', path.basename(jar)), version, { runtime: true, scope: 'title', work });
    console.log(`PASS: ${version} real Fabric, native-sync, monitor detection, original render path, VSync restore, clean exit`);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
