'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const test = require('node:test');
const root=path.join(__dirname,'..');
const minecraft=path.join(process.env.APPDATA||'', '.minecraft');

function runtimeClasspath(version) {
  const profile=path.join(process.env.APPDATA||'','.minecraft-launcher',`fabric-loader-0.20.1-${version}-launch.args`);
  if(fs.existsSync(profile)) {
    const lines=fs.readFileSync(profile,'utf8').split(/\r?\n/u);
    const index=lines.findIndex(line=>['-cp','-classpath','--class-path'].includes(line.trim().replace(/^"|"$/gu,'')));
    if(index>=0) return lines[index+1].trim().replace(/^"|"$/gu,'').replaceAll('\\\\','\\').split(path.delimiter);
  }
  const file=path.join(minecraft,'versions',version,`${version}.json`);
  if(!fs.existsSync(file))return null;
  const metadata=JSON.parse(fs.readFileSync(file,'utf8'));
  return [path.join(minecraft,'versions',version,`${version}.jar`),...metadata.libraries.map(l=>l.downloads?.artifact?.path&&path.join(minecraft,'libraries',l.downloads.artifact.path)).filter(p=>p&&fs.existsSync(p))];
}
function harness(t, name, source, classpath, prepare) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'xray-runtime-check-'));
  try {
    prepare?.(directory);
    const file=path.join(directory,`${name}.java`);fs.writeFileSync(file,source);
    const compile=spawnSync('javac',['-d',directory,file],{encoding:'utf8'});assert.equal(compile.status,0,compile.stderr);
    const args=path.join(directory,'runtime.args');
    const quote=value=>'"'+value.replaceAll('\\','/').replaceAll('"','\\"')+'"';
    fs.writeFileSync(args,['-Xmx512M','-Djava.awt.headless=true','-cp',quote([directory,...classpath].join(path.delimiter)),name,quote(directory)].join('\n'));
    const run=spawnSync('java',['@'+args],{cwd:directory,encoding:'utf8',windowsHide:true,timeout:150000,maxBuffer:1024*1024,env:{...process.env,APPDATA:directory}});
    assert.equal(run.status,0,(run.stdout||'').slice(-10000)+'\n'+run.stderr);
  } finally {
    assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('xray-runtime-check-'));
    fs.rmSync(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

for (const version of ['26.2', '26.3']) {
  test(`${version} visual mixins transform the actual Minecraft render classes`, {timeout:90000}, t => {
    if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
    const cp = runtimeClasspath(version);
    const jar = path.join(root, `assets/required-mods/x-launcher-menu-${version}.jar`);
    const mods = path.join(minecraft, 'mods');
    if (!cp || !fs.existsSync(jar) || !fs.existsSync(mods)) return t.skip('Built client and installed Fabric required');
    const api = fs.readdirSync(mods).find(name => name.startsWith('fabric-api-') && name.endsWith(`+${version}.jar`));
    // The builder also downloads a version-specific Fabric API for compilation.
    const cache = path.join(root, 'build/x-launcher-menu/fabric-api-cache');
    const cachedName = fs.existsSync(cache) && fs.readdirSync(cache).find(name => name.startsWith('fabric-api-') && name.endsWith(`+${version}.jar`));
    const cachedApi = path.join(cache, cachedName || 'missing');
    const apiPath = api ? path.join(mods, api) : cachedApi;
    if (!fs.existsSync(apiPath)) return t.skip('Matching Fabric API required');
    harness(t, 'VisualMixinCheck', `import java.lang.reflect.*;
public class VisualMixinCheck {
  public static void main(String[] args) throws Exception {
    Class<?> env = Class.forName("net.fabricmc.api.EnvType");
    Class<?> knot = Class.forName("net.fabricmc.loader.impl.launch.knot.Knot");
    Object launcher = knot.getConstructor(env).newInstance(env.getField("CLIENT").get(null));
    ClassLoader loader = (ClassLoader) knot.getMethod("init", String[].class).invoke(launcher,
        (Object) new String[]{"--version", "${version}", "--gameDir", args[0]});
    String[][] checks = {
      {"net.minecraft.client.renderer.Lightmap", "xclient$fullLight"},
      {"net.minecraft.client.renderer.fog.FogRenderer", "xclient$clearLiquid"},
      {"net.minecraft.client.renderer.ScreenEffectRenderer", "xclient$clearWater", "xclient$clearLavaFire"},
      {"net.minecraft.client.renderer.${version === '26.3' ? 'FirstPersonHandsAndItemsRenderer' : 'ItemInHandRenderer'}", "xclient$scaleItem", "xclient$scaleMap"}
    };
    for (String[] check : checks) {
      Class<?> target = Class.forName(check[0], false, loader);
      for (int i = 1; i < check.length; i++) {
        boolean found = false;
        for (Method method : target.getDeclaredMethods()) if (method.getName().contains(check[i])) found = true;
        if (!found) throw new AssertionError("Missing visual hook: " + check[0] + "/" + check[i]);
      }
    }
    System.out.println("VISUAL_MIXINS_OK");
    System.exit(0);
  }
}`, cp, directory => {
      const target = path.join(directory, 'mods'); fs.mkdirSync(target);
      fs.copyFileSync(apiPath, path.join(target, 'fabric-api.jar'));
      fs.copyFileSync(jar, path.join(target, 'x-launcher-menu.jar'));
    });
  });
}

test('26.3 ESP accessor transforms correctly with the installed Fabric, Iris and Sodium', {timeout:90000}, t=>{
  if(spawnSync('javac',['-version']).status!==0)return t.skip('JDK unavailable');
  const cp=runtimeClasspath('26.3');
  const mods=path.join(minecraft,'mods');
  if(!cp||!fs.existsSync(mods))return t.skip('Installed Fabric profile required');
  const names=fs.readdirSync(mods);
  const required=[/^iris-.*26\.3.*\.jar$/u,/^sodium-.*26\.3.*\.jar$/u,/^fabric-api-.*\+26\.3\.jar$/u].map(re=>names.find(name=>re.test(name)));
  if(required.some(name=>!name))return t.skip('Iris, Sodium and Fabric API required');
  const jar=path.join(root,'assets/required-mods/x-launcher-menu-26.3.jar');
  if(!fs.existsSync(jar))return t.skip('Build X Client first');
  harness(t,'IrisAccessorCheck',`import java.lang.reflect.*;
public class IrisAccessorCheck {
  public static void main(String[]args)throws Exception {
    Class<?> env=Class.forName("net.fabricmc.api.EnvType");
    Object client=env.getField("CLIENT").get(null);
    Class<?> knot=Class.forName("net.fabricmc.loader.impl.launch.knot.Knot");
    Object launcher=knot.getConstructor(env).newInstance(client);
    ClassLoader loader=(ClassLoader)knot.getMethod("init",String[].class).invoke(launcher,(Object)new String[]{"--version","26.3","--gameDir",args[0]});
    Class<?> render=Class.forName("com.mojang.blaze3d.systems.RenderSystem",true,loader);
    Class<?> cacheType=Class.forName("com.mojang.blaze3d.pipeline.PipelineCache",true,loader);
    Class<?> device=Class.forName("com.mojang.renderpearl.api.device.GpuDevice",false,loader);
    Class<?> shader=Class.forName("com.mojang.renderpearl.api.pipeline.ShaderSource",false,loader);
    Object cache=cacheType.getConstructor(device,shader).newInstance(null,null);
    render.getMethod("setFallbackPipelineCache",cacheType).invoke(null,cache);
    Class<?> accessor=Class.forName("dev.xlauncher.client.mixin.XLauncherRenderSystemAccessor",true,loader);
    Object resolved=accessor.getMethod("xclient$fallbackPipelineCache").invoke(null);
    if(resolved!=cache)throw new AssertionError("ESP did not resolve the vanilla fallback cache with Iris loaded");
    System.out.println("IRIS_ACCESSOR_OK");
    System.exit(0);
  }
}`,cp,directory=>{
    const target=path.join(directory,'mods');fs.mkdirSync(target);
    for(const name of required)fs.copyFileSync(path.join(mods,name),path.join(target,name));
    fs.copyFileSync(jar,path.join(target,'x-launcher-menu.jar'));
  });
});

test('seed session starts through the production argument-file classpath and retains worker failures', {timeout:180000}, t=>{
  if(spawnSync('javac',['-version']).status!==0)return t.skip('JDK unavailable');
  const cp=runtimeClasspath('26.3');
  const jar=path.join(root,'assets/required-mods/x-launcher-menu-26.3.jar');
  if(!cp||!fs.existsSync(jar))return t.skip('Installed Minecraft and built client required');
  harness(t,'SeedSessionCheck',`import java.lang.reflect.*;import java.util.*;import java.util.concurrent.*;import java.nio.file.*;
public class SeedSessionCheck {
  public static void main(String[]args)throws Exception {
    Class<?> type=Class.forName("dev.xlauncher.client.SeedXrayController$Session");
    Constructor<?> make=type.getDeclaredConstructor(String.class);make.setAccessible(true);Object session=make.newInstance("6608149111735331168");
    Class<?> chunk=Class.forName("dev.xlauncher.client.SeedXrayController$Chunk");
    Constructor<?> makeChunk=chunk.getDeclaredConstructor(int.class,int.class,int.class);makeChunk.setAccessible(true);Object coordinate=makeChunk.newInstance(0,0,0);
    Method read=type.getDeclaredMethod("read",chunk);read.setAccessible(true);
    Method close=type.getDeclaredMethod("close");close.setAccessible(true);
    Class<?> owner=Class.forName("dev.xlauncher.client.SeedXrayController");
    Field pool=owner.getDeclaredField("executor");pool.setAccessible(true);ExecutorService executor=(ExecutorService)pool.get(null);
    try {
      List<?> ores=(List<?>)read.invoke(session,coordinate);
      if(ores.isEmpty())throw new AssertionError("production bootstrap returned no ores");
      Field process=type.getDeclaredField("process");process.setAccessible(true);
      Process child=(Process)process.get(session);child.destroyForcibly();child.waitFor(10,TimeUnit.SECONDS);
      try { read.invoke(session,coordinate);throw new AssertionError("dead worker not detected"); }
      catch(InvocationTargetException expected) {
        if(!(expected.getCause() instanceof java.io.IOException))throw expected;
      }
      Path diagnostic=Path.of(System.getenv("APPDATA"),".minecraft-launcher","diagnostics","seed-xray.log");
      if(!Files.isRegularFile(diagnostic)||!Files.readString(diagnostic).contains("Seed worker stopped"))throw new AssertionError("worker failure diagnostic was lost");
    } finally {close.invoke(session);executor.shutdown();if(!executor.awaitTermination(20,TimeUnit.SECONDS))executor.shutdownNow();}
    System.out.println("SEED_SESSION_OK");
  }
}`,[...cp,jar]);
});
