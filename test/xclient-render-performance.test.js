'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');

function runJava(t, source) {
  if (spawnSync('javac', ['-version'], { windowsHide: true }).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-render-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'RenderCheck.java'), source);
  for (const [command, args] of [['javac', ['-d', directory, path.join(directory, 'RenderCheck.java')]], ['java', ['-cp', directory, 'RenderCheck']]]) {
    const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr || result.stdout);
  }
}

test('fullbright updates once per activation or texture replacement and restores vanilla lighting', t => {
  const source = fs.readFileSync(path.join(root, 'scripts/x-client-java/dev/xlauncher/client/mixin/XLauncherFullbrightMixin.java'), 'utf8');
  // Execute the actual injection body against a counting command encoder.
  const body = source.slice(source.indexOf('  @Shadow private'), source.lastIndexOf('}'))
    .replace(/@(Shadow|Unique) /g, '').replace(/  @Inject\([^\n]*\)\r?\n/g, '');
  runJava(t, `public class RenderCheck {
    ${body}
    static void check(boolean ok) { if (!ok) throw new AssertionError(); }
    public static void main(String[] args) {
      RenderCheck mixin = new RenderCheck();
      mixin.texture = new GpuTexture();
      LightmapRenderState state = new LightmapRenderState();
      for (int i=0; i<10000; i++) {
        CallbackInfo ci = new CallbackInfo(); mixin.xclient$fullLight(state, ci); check(ci.cancelled);
      }
      check(RenderSystem.submits == 1);
      mixin.texture = new GpuTexture(); mixin.xclient$fullLight(state, new CallbackInfo());
      check(RenderSystem.submits == 2);
      XLauncherMenuClient.enabled = false;
      CallbackInfo vanilla = new CallbackInfo(); mixin.xclient$fullLight(state, vanilla);
      check(state.needsUpdate && !vanilla.cancelled);
      state.needsUpdate = false; mixin.xclient$fullLight(state, new CallbackInfo()); check(!state.needsUpdate);
      XLauncherMenuClient.enabled = true; mixin.xclient$fullLight(state, new CallbackInfo());
      check(RenderSystem.submits == 3);
    }
  }
  class GpuTexture {}
  class Vector4f { Vector4f(float a,float b,float c,float d) {} }
  class LightmapRenderState { boolean needsUpdate; }
  class CallbackInfo { boolean cancelled; void cancel() { cancelled=true; } }
  class XLauncherMenuClient { static boolean enabled=true; static boolean shouldForceFullbright() { return enabled; } }
  class RenderSystem {
    static int submits;
    static RenderSystem getDevice() { return new RenderSystem(); }
    RenderSystem createCommandEncoder() { return this; }
    void clearColorTexture(GpuTexture texture, Vector4f color) {}
    void submit() { submits++; }
  }`);
});

test('HUD reuses method discovery for every item and pose instead of enumerating methods per frame', t => {
  const source = fs.readFileSync(path.join(root, 'scripts/build-x-launcher-menu-mod.parts/part-03.jsfrag'), 'utf8');
  const start = source.indexOf('  private static final ClassValue<java.util.List<Method>> METHOD_CACHE');
  assert.ok(start > 0);
  const body = source.slice(start, source.indexOf('  private static Object invokeCompatibleOneArg(', start));
  runJava(t, `import java.lang.reflect.Method;
  public class RenderCheck {
    ${body}
    public static void main(String[] args) {
      var first = allMethods(Child.class);
      for (int i=0; i<10000; i++) if (allMethods(Child.class) != first) throw new AssertionError("discovered again");
      if (first.stream().noneMatch(m -> m.getName().equals("hidden"))) throw new AssertionError("lost inherited methods");
      if (first.stream().noneMatch(m -> m.getName().equals("child"))) throw new AssertionError("lost child methods");
      if (allMethods(Parent.class) == first) throw new AssertionError("shared across classes");
      try { first.clear(); throw new AssertionError("mutable cache"); } catch (UnsupportedOperationException expected) {}
    }
  }
  class Parent { private void hidden() {} }
  class Child extends Parent { public void child() {} }`);
});

test('HUD color settings never query the preferences backend after loading and edits stay live', t => {
  const builder = fs.readFileSync(path.join(root, 'scripts/build-x-launcher-menu-mod.parts/part-01.jsfrag'), 'utf8');
  const marker = "'dev/xlauncher/client/XClientColorModes.java': String.raw`";
  const start = builder.indexOf(marker) + marker.length;
  const source = builder.slice(start, builder.indexOf('\n`,', start))
    .replace(/^package .*;\r?$/m, '').replace(/^import .*;\r?$/gm, '')
    .replace('public final class XClientColorModes', 'final class XClientColorModes');
  runJava(t, `import java.awt.Color;
  import java.util.*;
  import java.util.prefs.*;
  import java.util.concurrent.ConcurrentHashMap;
  ${source}
  public class RenderCheck {
    static int reads, writes;
    static void check(boolean value) { if (!value) throw new AssertionError(); }
    public static class Factory implements PreferencesFactory {
      private final Preferences root = new Memory(null, "");
      public Preferences userRoot() { return root; }
      public Preferences systemRoot() { return root; }
    }
    static class Memory extends AbstractPreferences {
      Map<String,String> values = new HashMap<>();
      Memory(AbstractPreferences parent,String name) { super(parent,name); }
      protected String getSpi(String key) { reads++; return values.get(key); }
      protected void putSpi(String key,String value) { writes++; values.put(key,value); }
      protected void removeSpi(String key) { writes++; values.remove(key); }
      protected String[] keysSpi() { return values.keySet().toArray(new String[0]); }
      protected String[] childrenNamesSpi() { return new String[0]; }
      protected AbstractPreferences childSpi(String name) { return new Memory(this,name); }
      protected void removeNodeSpi() {} protected void syncSpi() {} protected void flushSpi() {}
    }
    public static void main(String[] args) throws Exception {
      System.setProperty("java.util.prefs.PreferencesFactory", "RenderCheck$Factory");
      check(XClientColorModes.resolve("hud",0x123456)==0xFF123456);
      check(XClientColorModes.resolve("hud",0xABCDEF)==0xFFABCDEF);
      check(XClientColorModes.option("hud",true));
      check(!XClientColorModes.option("hud",false));
      check(XClientColorModes.opacity("hitcolor")==77);
      int loadedReads=reads, loadedWrites=writes;
      for(int i=0;i<10000;i++) {
        XClientColorModes.resolve("hud",0x123456); XClientColorModes.staticColor("hud",0x123456);
        XClientColorModes.opacity("hud"); XClientColorModes.rainbow("hud"); XClientColorModes.option("hud",true);
      }
      check(reads==loadedReads && writes==loadedWrites);
      XClientColorModes.setRainbow("hud",true); check(XClientColorModes.rainbow("hud"));
      XClientColorModes.setColor("hud",0xAA112233); check(!XClientColorModes.rainbow("hud"));
      check(XClientColorModes.staticColor("hud",0)==0x112233);
      XClientColorModes.setOpacity("hud",0); check(XClientColorModes.opacity("hud")==48);
      XClientColorModes.setOpacity("hud",999); check(XClientColorModes.resolve("hud",0)==0xFF112233);
      XClientColorModes.setOption("hud",false); check(!XClientColorModes.option("hud",true));
      XClientColorModes.setColor("hud/test",0x654321); check(XClientColorModes.staticColor("hud_test",0)==0x654321);
      var field=XClientColorModes.class.getDeclaredField("SETTINGS"); field.setAccessible(true);
      ((Map<?,?>)field.get(null)).clear();
      check(XClientColorModes.resolve("hud",0)==0xFF112233);
      check(!XClientColorModes.option("hud",true));
      XClientColorModes.reset("hud");
      check(XClientColorModes.resolve("hud",0x556677)==0xFF556677);
      check(XClientColorModes.option("hud",true));
      loadedReads=reads;
      for(int i=0;i<10000;i++) XClientColorModes.resolve("hud",0);
      check(reads==loadedReads);
    }
  }`);
});
