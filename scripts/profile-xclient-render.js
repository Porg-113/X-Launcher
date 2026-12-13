'use strict';

// Isolated, offline diagnostic client. Never edits the installed game or launcher settings.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { classpath, argfile, minecraft } = require('../mods/x-client-performance/build');
const root = path.resolve(__dirname, '..');
const version = '26.3';
const work = fs.mkdtempSync(path.join(root, 'build', 'xclient-profile-'));
const game = path.join(work, 'game');
const classes = path.join(work, 'classes');
const source = path.join(work, 'src');
for (const dir of [classes, source, path.join(game, 'mods'), path.join(work, 'appdata/.minecraft-launcher')]) fs.mkdirSync(dir, { recursive: true });
const jarArgument = process.argv.slice(2).find(value => !value.startsWith('--'));
const jar = jarArgument ? path.resolve(jarArgument) : path.join(root, 'assets/required-mods/x-launcher-menu-26.3.jar');
const withoutClient = process.argv.includes('--without-client');
const phases = process.argv.includes('--short')
  ? ['warmup', 'disabled', 'original', 'disabled', 'original', 'disabled']
  : ['warmup', 'disabled', 'original', 'disabled', 'bright', 'armor', 'crosshair', 'blockoutline', 'shortitems', 'fps,coords', 'original', 'disabled'];
if (!withoutClient) fs.copyFileSync(jar, path.join(game, 'mods/x-client.jar'));
const available = fs.readdirSync(path.join(minecraft, 'mods'));
for (const prefix of ['fabric-api-', 'sodium-', 'lithium-', 'ferritecore-', 'ImmediatelyFast-', 'iris-', 'InfiniteZoom-']) {
  if (process.argv.includes('--minimal') && ['ImmediatelyFast-', 'iris-'].includes(prefix)) continue;
  const filename = available.find(name => name.startsWith(prefix) && name.endsWith('.jar'));
  if (filename) fs.copyFileSync(path.join(minecraft, 'mods', filename), path.join(game, 'mods', filename));
}
const fixtureFile = path.join(root, 'mods/x-client-performance/build/world-fixture-26.3-latest.txt');
if (!fs.existsSync(fixtureFile)) throw new Error('Prepare an isolated 26.3 world fixture first');
fs.cpSync(fs.readFileSync(fixtureFile, 'utf8').trim(), path.join(game, 'saves/ProfileWorld'), { recursive: true });
fs.writeFileSync(path.join(game, 'options.txt'), 'enableVsync:false\nmaxFps:260\nfullscreen:false\npauseOnLostFocus:false\nrenderDistance:2\nsimulationDistance:5\nentityDistanceScaling:0.5\n');
fs.writeFileSync(path.join(work, 'appdata/.minecraft-launcher/x-launcher-menu.json'), JSON.stringify({ enabled: [], keys: {} }));
fs.writeFileSync(path.join(source, 'ProfileMixin.java'), `package dev.xclient.diagnostic.mixin;
import dev.xclient.diagnostic.ProfileProbe;
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.*;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
@Mixin(value=Minecraft.class,remap=false)
public class ProfileMixin {
 @Inject(method="runTick(Z)V",at=@At("RETURN"))
 private void diagnostic$tick(boolean tick, CallbackInfo ci) { ProfileProbe.update((Minecraft)(Object)this); }
 @Inject(method="renderFrame(Z)V",at=@At("RETURN"))
 private void diagnostic$frame(boolean tick, CallbackInfo ci) { ProfileProbe.frame((Minecraft)(Object)this); }
 @Inject(method="renderFrame(Z)V",at=@At(value="INVOKE",target="Lcom/mojang/renderpearl/api/device/GpuSurface;present()V",shift=At.Shift.AFTER))
 private void diagnostic$presented(boolean tick, CallbackInfo ci) { ProfileProbe.frames++; }
}`);
fs.writeFileSync(path.join(source, 'LimitMixin.java'), `package dev.xclient.diagnostic.mixin;
import com.mojang.blaze3d.platform.FramerateLimitTracker;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.*;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
@Mixin(value=FramerateLimitTracker.class,remap=false)
public class LimitMixin {
 @Inject(method="getFramerateLimit()I",at=@At("HEAD"),cancellable=true)
 private void diagnostic$limit(CallbackInfoReturnable<Integer> ci) { ci.setReturnValue(260); }
}`);
fs.writeFileSync(path.join(source, 'ProfileProbe.java'), `package dev.xclient.diagnostic;
import net.minecraft.client.Minecraft;
import java.nio.file.*;
import java.lang.reflect.*;
public class ProfileProbe {
 public static long frames;
 private static boolean moved;
 public static void frame(Minecraft client) {
  if (!moved && client.getWindow()!=null && client.getWindow().handle()!=0) {
   org.lwjgl.sdl.SDLVideo.SDL_SetWindowPosition(client.getWindow().handle(),-10000,-10000);
   moved=true;
  }
 }
 private static long started, phaseStart, phaseFrames;
 private static int phase=-1;
 private static boolean initialized;
 private static final String[] phases=${JSON.stringify(phases).replace(/^\[/, '{').replace(/\]$/, '}')};
 public static void update(Minecraft client) {
  try {
   if (!client.isGameLoadFinished() || client.level==null || client.player==null) return;
   long now=System.nanoTime();
   if (!initialized) {
    initialized=true;
    org.lwjgl.sdl.SDLVideo.SDL_SetWindowPosition(client.getWindow().handle(),-10000,-10000);
    var server=client.getSingleplayerServer();
    server.execute(()-> {
     var commands=server.getCommands(); var stack=server.createCommandSourceStack();
     for (String command:new String[]{"gamemode creative @a", "tp @a 0 70 -6 0 23", "time set noon", "weather clear", "give @a minecraft:diamond_sword", "item replace entity @a armor.head with minecraft:diamond_helmet", "item replace entity @a armor.chest with minecraft:diamond_chestplate", "item replace entity @a armor.legs with minecraft:diamond_leggings", "item replace entity @a armor.feet with minecraft:diamond_boots"}) commands.performPrefixedCommand(stack,command);
    });
    started=phaseStart=now; phaseFrames=frames; phase=0;
    return;
   }
   if (now-phaseStart < (phase==0 ? 15 : 8)*1_000_000_000L) return;
   String line=phases[phase]+","+((frames-phaseFrames)*1e9/(now-phaseStart))+","+(frames-phaseFrames)+"\\n";
   Files.writeString(client.gameDirectory.toPath().resolve("phases.csv"),line,StandardOpenOption.CREATE,StandardOpenOption.APPEND);
   System.out.println("XCLIENT_PROFILE "+line.trim());
   phase++;
   if (phase>=phases.length) { client.stop(); return; }
   if (!${withoutClient}) configure(phases[phase]);
   phaseStart=System.nanoTime(); phaseFrames=frames;
  } catch(Throwable failure) { failure.printStackTrace(); client.stop(); }
 }
 private static void configure(String name) throws Exception {
  Class<?> modules=Class.forName("dev.xlauncher.client.MenuModules");
  Field all=modules.getDeclaredField("MODULES"); all.setAccessible(true);
  Method load=modules.getDeclaredMethod("load"); load.setAccessible(true); load.invoke(null);
  String enabled=name.equals("original") ? "sprint,bright,zoom,blockoutline,fps,coords,armor,crosshair" : name;
  for (Object module:(Object[])all.get(null)) {
   Field id=module.getClass().getDeclaredField("id"), active=module.getClass().getDeclaredField("enabled");
   id.setAccessible(true); active.setAccessible(true);
   active.setBoolean(module,java.util.Arrays.asList(enabled.split(",")).contains((String)id.get(module)));
  }
  Class.forName("dev.xlauncher.client.ItemScaleSettings").getMethod("setValue",int.class).invoke(null,name.equals("shortitems") ? -10 : 0);
 }
}`);
const cp = classpath(version, true);
function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw new Error(`${command}: ${result.status}`);
}
run('javac', [argfile(path.join(work, 'compile.args'), ['-proc:none', '-cp', cp.join(path.delimiter), '-d', classes, ...fs.readdirSync(source).map(name => path.join(source, name))])]);
fs.writeFileSync(path.join(classes, 'fabric.mod.json'), JSON.stringify({ schemaVersion: 1, id: 'xclient-diagnostic', version: '1', environment: 'client', mixins: ['diagnostic.mixins.json'] }));
fs.writeFileSync(path.join(classes, 'diagnostic.mixins.json'), JSON.stringify({ required: true, package: 'dev.xclient.diagnostic.mixin', compatibilityLevel: 'JAVA_21', client: ['ProfileMixin', 'LimitMixin'], injectors: { defaultRequire: 1 } }));
run('jar', ['--create', '--file', path.join(game, 'mods/diagnostic.jar'), '-C', classes, '.']);
const meta = JSON.parse(fs.readFileSync(path.join(minecraft, 'versions/26.3/26.3.json'), 'utf8'));
const args = ['-Xmx1024M', '--enable-native-access=ALL-UNNAMED', ...(!process.argv.includes('--no-jfr') ? [`-XX:StartFlightRecording=filename=${path.join(work, 'render.jfr').replaceAll('\\', '/')},settings=profile,dumponexit=true`] : []), '-cp', cp.join(path.delimiter), 'net.fabricmc.loader.impl.launch.knot.KnotClient', '--version', version, '--gameDir', game, '--assetsDir', path.join(minecraft, 'assets'), '--assetIndex', meta.assetIndex.id, '--username', 'RenderTest', '--uuid', '00000000000040008000000000000001', '--accessToken', '0', '--userType', 'msa', '--versionType', 'release', '--width', '854', '--height', '480', '--quickPlaySingleplayer', 'ProfileWorld'];
console.log(`XClient diagnostic: ${work}`);
const output = fs.openSync(path.join(work, 'client.log'), 'w');
const result = spawnSync('java', [argfile(path.join(work, 'launch.args'), args)], { cwd: game, windowsHide: true, timeout: 240000, env: { ...process.env, APPDATA: path.join(work, 'appdata'), X_LAUNCHER_PROFILE_SETTINGS_FILE: path.join(work, 'appdata/.minecraft-launcher/x-launcher-menu.json') }, stdio: ['ignore', output, output] });
console.log(JSON.stringify({ status: result.status, signal: result.signal, error: result.error?.message }));
fs.closeSync(output);
const clientLog = fs.readFileSync(path.join(work, 'client.log'), 'utf8');
const invalidSurface = /Cannot acquire minimized window|Couldn't acquire next surface texture/.test(clientLog);
const rows = fs.existsSync(path.join(game, 'phases.csv')) ? fs.readFileSync(path.join(game, 'phases.csv'), 'utf8').trim().split(/\r?\n/) : [];
fs.writeFileSync(path.join(work, 'result.json'), JSON.stringify({
  clientExitedCleanly: result.status === 0,
  completedAllPhases: rows.length === phases.length,
  ratesValid: result.status === 0 && rows.length === phases.length && !invalidSurface,
  invalidSurface,
  metric: 'successful GPU surface presents per second; never count early render returns as rendered frames'
}, null, 2) + '\n');
if (invalidSurface) console.error('FPS measurement invalid: the test surface was minimized or unavailable.');
if (fs.existsSync(path.join(game, 'phases.csv'))) console.log(fs.readFileSync(path.join(game, 'phases.csv'), 'utf8'));
if (result.error || result.status !== 0 || rows.length !== phases.length || invalidSurface) { console.error(clientLog.slice(-6000)); process.exitCode = 1; }
