'use strict';

// Real Fabric client smoke test in an isolated game directory, never the user's profile.
// A separate, test-only mixin hides the window and stops the client after 22s at the title screen.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { root, minecraft, supported, modern, classpath, run, argfile } = require('./build');

const worldFixture = process.env.XCLIENT_WORLD_FIXTURE;
const vanillaControl = process.env.XCLIENT_VANILLA_CONTROL === 'true';
const requested = process.argv.slice(2);
const selected = requested.includes('--all') ? supported : requested.length ? requested : ['1.14', '1.21.11', ...modern];
for (const version of selected) {
  assert(supported.includes(version));
  if (!modern.includes(version)) {
    run(process.execPath, [path.join(root, 'classic-smoke-test.js'), version]);
    continue;
  }
  const jar = path.join(root, 'dist', `x-client-performance-1.1.0-mc${version}.jar`);
  assert(fs.existsSync(jar), 'Build first with node build.js');
  const work = fs.mkdtempSync(path.join(root, 'build', `smoke-${version}-`));
  const source = path.join(work, 'src', 'dev', 'xclient', 'smoke', 'SmokeMixin.java');
  const classes = path.join(work, 'classes');
  const game = path.join(work, 'game');
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.mkdirSync(classes, { recursive: true });
  fs.mkdirSync(path.join(game, 'mods'), { recursive: true });
  fs.mkdirSync(path.join(game, 'config'), { recursive: true });
  if (!vanillaControl) fs.copyFileSync(jar, path.join(game, 'mods', path.basename(jar)));
  if (worldFixture) fs.cpSync(worldFixture, path.join(game, 'saves/PerformanceTestWorld'), { recursive: true });
  if (process.env.XCLIENT_PERFORMANCE_TEST_MODS_DIR) {
    const directory = path.resolve(process.env.XCLIENT_PERFORMANCE_TEST_MODS_DIR, version);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'fixtures.json'), 'utf8'));
    for (const mod of manifest) fs.copyFileSync(path.join(directory, mod.filename), path.join(game, 'mods', mod.filename));
    console.log(`Compatibility stack: ${manifest.map(mod => mod.filename).join(', ')}`);
  } else if (process.env.XCLIENT_PERFORMANCE_TEST_COMPAT === 'true') {
    const available = fs.readdirSync(path.join(minecraft, 'mods'));
    for (const prefix of ['fabric-api-', 'sodium-', 'iris-']) {
      const name = available.find(name => name.startsWith(prefix) && name.includes(version) && name.endsWith('.jar'));
      assert(name, `Missing installed ${prefix} build for ${version}`);
      fs.copyFileSync(path.join(minecraft, 'mods', name), path.join(game, 'mods', name));
    }
  }
  fs.writeFileSync(path.join(game, 'config', 'x-client-performance.json'), JSON.stringify({ enabled: true, telemetry: true, benchmark: true, benchmarkPhaseSeconds: 5, monitorSync: process.env.XCLIENT_MONITOR_SYNC_TEST === "true" }));
  fs.writeFileSync(path.join(game, 'options.txt'), 'enableVsync:false\nmaxFps:260\npauseOnLostFocus:false\nrenderDistance:4\nsimulationDistance:5\nentityDistanceScaling:3.0\n');
  const hide = version !== '26.3'
    ? 'org.lwjgl.glfw.GLFW.glfwHideWindow(client.getWindow().handle());'
    : 'org.lwjgl.sdl.SDLVideo.SDL_SetWindowPosition(client.getWindow().handle(), -10000, -10000);';
  fs.writeFileSync(source, `package dev.xclient.smoke;
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
@Mixin(value = Minecraft.class, remap = false)
public abstract class SmokeMixin {
  @Unique private boolean smoke$hidden;
  @Unique private long smoke$started;
  @Unique private long smoke$worldReady;
  @Inject(method = "renderFrame(Z)V", at = @At("HEAD"))
  private void smoke$hide(boolean tick, CallbackInfo ci) {
    Minecraft client = (Minecraft)(Object)this;
    if (!smoke$hidden) { ${hide} smoke$hidden = true; }
  }
  @Inject(method = "runTick(Z)V", at = @At("RETURN"))
  private void smoke$run(boolean tick, CallbackInfo ci) throws Exception {
    Minecraft client = (Minecraft)(Object)this;
    if (!client.isGameLoadFinished() || ${version === '26.3' ? 'client.gui.overlay() != null' : 'dev.xclient.performance.GameAccess.hasOverlay(client)'}) return;
    ${worldFixture ? `if (client.level == null || client.player == null) return;
    if (smoke$worldReady == 0) {
      smoke$worldReady = System.nanoTime();
      var server = client.getSingleplayerServer();
      server.execute(() -> {
        var source = server.createCommandSourceStack();
        var commands = server.getCommands();
        commands.performPrefixedCommand(source, "gamemode spectator @a");
        commands.performPrefixedCommand(source, "tp @a 0 70 -6 0 23");
        commands.performPrefixedCommand(source, "weather clear");
        commands.performPrefixedCommand(source, "time set noon");
        for (int z = 0; z < 12; z++) for (int x = 0; x < 16; x++)
          commands.performPrefixedCommand(source, "summon minecraft:item " + (x * 1.8 - 13.5) + " 65 " + (z * 1.8) + " {Item:{id:'minecraft:stone',count:64},NoGravity:1b,PickupDelay:32767,Age:-32768}");
        for (int z = 0; z < 4; z++) for (int x = 0; x < 8; x++)
          commands.performPrefixedCommand(source, "summon minecraft:zombie " + (x * 3 - 10.5) + " 64 " + (z * 3 + 4) + " {NoAI:1b,NoGravity:1b,Silent:1b,PersistenceRequired:1b,Invulnerable:1b}");
      });
      return;
    }
    if (System.nanoTime() - smoke$worldReady < 12_000_000_000L) return;
    if (smoke$started == 0) { dev.xclient.probe.ItemBoundsProbe.run(client); smoke$started = System.nanoTime(); }
    ` : 'if (smoke$started == 0) smoke$started = System.nanoTime();'}
    if (System.nanoTime() - smoke$started > ${worldFixture ? 60 : 22}_000_000_000L) {
      java.nio.file.Files.writeString(client.gameDirectory.toPath().resolve("smoke-passed.txt"), "Fabric title-screen lifecycle completed");
      client.stop();
    }
  }
}`);
  const limiterSource = path.join(path.dirname(source), 'TestMenuLimitMixin.java');
  fs.writeFileSync(limiterSource, `package dev.xclient.smoke;
import com.mojang.blaze3d.platform.FramerateLimitTracker;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
// TEST ONLY: remove the vanilla title-screen 60 FPS cap in both A/B phases.
// The distributed mod does not include this class and never changes the user's FPS/VSync settings.
@Mixin(value = FramerateLimitTracker.class, remap = false)
public abstract class TestMenuLimitMixin {
  @Inject(method = "getFramerateLimit()I", at = @At("HEAD"), cancellable = true)
  private void smoke$uncapped(CallbackInfoReturnable<Integer> ci) { ci.setReturnValue(260); }
}`);
  const cp = classpath(version, true);
  run('javac', [argfile(path.join(work, 'compile.args'), ['-proc:none', '-cp', [jar, ...cp].join(path.delimiter), '-d', classes, source, limiterSource, path.join(root, "src/smoke/java/dev/xclient/smoke/ItemBoundsProbe.java")])]);
  fs.writeFileSync(path.join(classes, 'fabric.mod.json'), JSON.stringify({ schemaVersion: 1, id: 'x-performance-smoke', version: '1.1.0', environment: 'client', mixins: ['smoke.mixins.json'] }));
  fs.writeFileSync(path.join(classes, 'smoke.mixins.json'), JSON.stringify({ required: true, package: 'dev.xclient.smoke', compatibilityLevel: 'JAVA_21', client: ['SmokeMixin', 'TestMenuLimitMixin'], injectors: { defaultRequire: 1 } }));
  run('jar', ['--create', '--file', path.join(game, 'mods', 'smoke-test.jar'), '-C', classes, '.']);
  const localMeta = path.join(minecraft, 'versions', version, `${version}.json`);
  const metadata = JSON.parse(fs.readFileSync(fs.existsSync(localMeta) ? localMeta : path.join(root, 'build/ports', version, 'minecraft.json'), 'utf8'));
  const args = ['-Xmx1536M', '--enable-native-access=ALL-UNNAMED', '-Dfabric.log.level=info', '-cp', cp.join(path.delimiter),
    'net.fabricmc.loader.impl.launch.knot.KnotClient', '--version', version, '--gameDir', game,
    '--assetsDir', fs.existsSync(path.join(root, 'build/runtime-assets/indexes', `${metadata.assetIndex.id}.json`)) ? path.join(root, 'build/runtime-assets') : path.join(minecraft, 'assets'), '--assetIndex', metadata.assetIndex.id,
    '--username', 'PerformanceTest', '--uuid', '00000000000040008000000000000001', '--accessToken', '0',
    '--userType', 'msa', '--versionType', 'release', '--width', '640', '--height', '360'];
  if (worldFixture) args.push('--quickPlaySingleplayer', 'PerformanceTestWorld');
  console.log(`Testing actual Fabric client ${version}; isolated logs: ${work}`);
  const output = fs.openSync(path.join(work, 'client-output.log'), 'w');
  const result = spawnSync('java', [argfile(path.join(work, 'launch.args'), args)], {
    cwd: game, stdio: ['ignore', output, output], windowsHide: true, timeout: worldFixture ? 240000 : 120000
  });
  fs.closeSync(output);
  if (result.error || result.status !== 0 || !fs.existsSync(path.join(game, 'smoke-passed.txt'))) {
    console.error(fs.readFileSync(path.join(work, 'client-output.log'), 'utf8').slice(-14000));
    throw result.error || new Error(`Minecraft ${version} smoke failed: exit ${result.status}`);
  }
  if (vanillaControl) { console.log(`PASS: ${version} control client without performance mod`); continue; }
  const metrics = fs.readdirSync(path.join(game, 'logs')).find(name => /^x-client-performance-.*\.csv$/.test(name));
  assert(metrics, 'No telemetry produced');
  const rows = fs.readFileSync(path.join(game, 'logs', metrics), 'utf8').trim().split(/\r?\n/).slice(1).map(line => line.split(','));
  const activeMode = process.env.XCLIENT_MONITOR_SYNC_TEST === 'true' ? 'monitor' : 'throughput';
  for (const mode of ['observe', activeMode]) {
    const matching = rows.filter(row => row[1] === mode && Number(row[2]) >= 4.0);
    assert(matching.length, `Missing full ${mode} interval`);
    assert(matching.some(row => Number(row[6]) > 0 && Number(row[8]) > 0), `No renders or presents in ${mode}`);
  }
  assert(rows.some(row => row[1] === activeMode && Number(row[3]) > 0), 'No real monitor rate detected');
  if (activeMode === 'monitor') assert(rows.some(row => row[1] === activeMode && Number(row[7]) > 0), 'No redundant render attempts skipped');
  else {
    assert(rows.every(row => Number(row[7]) === 0), 'Default mode must not skip full frames');
    assert(rows.some(row => row[1] === activeMode && Number(row[20]) > 0), 'No native swaps avoided');
    assert(rows.some(row => row[1] === activeMode && Number(row[19]) > 0), 'No native swaps performed');
  }
  if (worldFixture) {
    const probe = path.join(game, 'item-bounds-probe.txt');
    assert(fs.existsSync(probe), 'Actual item model probe did not complete');
    console.log(fs.readFileSync(probe, 'utf8').trim());
    // Exclude the probe burst: actual world frames must continue hitting the cache afterwards.
    assert(rows.filter(row => row[1] === activeMode && Number(row[17]) > 1000).length >= 2, 'No sustained in-world item cache use');
  }
  const log = fs.readFileSync(path.join(work, 'client-output.log'), 'utf8');
  assert(!/Monitor scheduling disabled|Mixin apply.*failed|InjectionError/.test(log), 'Fail-open fallback or mixin error detected');
  require('./validation-proof')(path.join(game, 'mods', path.basename(jar)), version, { runtime: true, scope: worldFixture ? 'world' : 'title', work });
  console.log(`PASS: ${version} real Fabric client, monitor detection, both benchmark modes, rendering, present calls, clean shutdown`);
}
