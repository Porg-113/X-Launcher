'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '../scripts/build-x-launcher-menu-mod.js'));

test('HUD layout keeps elements on screen and outside the centered menu', (t) => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-ui-layout-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const layout = source.match(/'dev\/xlauncher\/client\/UiEditorLayout.java': String.raw`([\s\S]*?)`,/)[1]
    .replace('package dev.xlauncher.client;', '');
  fs.writeFileSync(path.join(directory, 'UiEditorLayout.java'), layout);
  fs.writeFileSync(path.join(directory, 'LayoutHarness.java'), `
import java.util.*;
public class LayoutHarness {
  static void check(boolean value) { if (!value) throw new AssertionError(); }
  static boolean overlaps(int[] a, int[] b) {
    return a[0] < b[0]+b[2] && a[0]+a[2] > b[0] && a[1] < b[1]+b[3] && a[1]+a[3] > b[1];
  }
  public static void main(String[] args) {
    for (int[] screen : new int[][] {{854,480}, {640,360}, {427,240}, {320,240}}) {
      int width=screen[0], height=screen[1];
      int panelW=Math.min(292,width-20), panelH=186;
      int[] panel={(width-panelW)/2-4,(height-panelH)/2-4,panelW+8,panelH+8};
      List<int[]> obstacles=new ArrayList<>(List.of(panel));
      for (int[] size : new int[][] {{49,24},{62,14},{86,26},{174,22},{37,16}}) {
        int[] original={width/2,height/2,size[0],size[1]};
        int[] position=UiEditorLayout.place(original,width,height,obstacles);
        if (position==null) position=UiEditorLayout.place(original,width,height,List.of(panel));
        // Very small viewports may have no room for tall HUD elements.
        if (position==null) { check(height==240); continue; }
        int[] placed={position[0],position[1],size[0],size[1]};
        check(placed[0]>=0 && placed[1]>=0 && placed[0]+size[0]<=width && placed[1]+size[1]<=height);
        check(!overlaps(placed,panel));
        obstacles.add(placed);
      }
    }
    int[] unchanged=UiEditorLayout.place(new int[]{8,8,49,24},854,480,List.of(new int[]{277,147,300,194}));
    check(Arrays.equals(unchanged,new int[]{8,8}));
    check(UiEditorLayout.place(new int[]{0,0,900,24},854,480,List.of())==null);
    check(UiEditorLayout.place(new int[]{0,0,49,24},854,480,List.of(new int[]{0,0,854,480}))==null);
  }
}`);
  const compile = spawnSync('javac', ['UiEditorLayout.java', 'LayoutHarness.java'], { cwd: directory, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'LayoutHarness'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('vanilla effects remain reachable through the module-filtered UI editor', () => {
  const ids = [...source.matchAll(/new Module\("([^"]+)"/g)].map(match => match[1]);
  assert.ok(ids.includes('effects'), 'effects must have a regular menu entry to survive editorIds filtering');
  assert.match(source, /new Module\("effects",[^\n]+false, false\)/);
});

test('editor includes enabled overlays and always includes effects', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-ui-enabled-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const method = source.match(/static String\[\] editorIds\(\)[\s\S]*?\n  }/)[0];
  const ids = source.match(/private static final String\[\] IDS = \{[^}]+\};/)[0];
  fs.writeFileSync(path.join(directory, 'EnabledHarness.java'), `
import java.util.*;
class MenuModules {
  record ModuleData(String id,boolean enabled){}
  static class Module { String id; boolean enabled; Module(String id,boolean enabled){this.id=id;this.enabled=enabled;} }
  static Module[] modules={new Module("fps",false),new Module("coords",true),new Module("effects",false),new Module("zoom",true)};
  static Module[] standardModules(){return modules;}
}
public class EnabledHarness {
  ${ids}
  ${method}
  static void check(String... expected){if(!Arrays.equals(editorIds(),expected))throw new AssertionError(Arrays.toString(editorIds()));}
  public static void main(String[] args){
    check("coords","effects");
    MenuModules.modules[0].enabled=true; check("fps","coords","effects");
    MenuModules.modules[1].enabled=false; check("fps","effects");
    MenuModules.modules[0].enabled=false; check("effects");
    MenuModules.modules[2].enabled=true; check("effects");
  }
}`);
  const compile = spawnSync('javac', ['EnabledHarness.java'], { cwd: directory, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'EnabledHarness'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('HUD editing is automatic and dragging can cross the menu but drops inside revert', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-ui-drag-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const methods = ['isUiEditing', 'updateUiDrag', 'finishUiDrag', 'rectanglesOverlap', 'overlayOverlaps', 'keepOverlaysOutsideMenu']
    .map(name => source.match(new RegExp(`private (?:boolean|void) ${name}\\([^]*?\\n  }`))[0]).join('\n');
  fs.writeFileSync(path.join(directory, 'DragHarness.java'), `
class OverlaySettings {
  static int x=10,y=10; static float scale=1f;
  static int x(String id){return id.equals("fps")?x:500;} static int y(String id){return id.equals("fps")?y:10;}
  static int size(String id){return 1;} static float scale(String id){return scale;}
  static void setScale(String id,float value){scale=value;}
  static void setPosition(String id,int px,int py){x=px;y=py;}
  static String[] editorIds(){return new String[]{"fps","effects"};}
}
class UiEditorLayout { static int[] place(int[] b,int w,int h,java.util.List<int[]> obstacles){return new int[]{0,0};} }
public class DragHarness {
  boolean adminEditorMode,galleryMode,resizingOverlay;
  String draggingOverlay="fps";
  int width=640,height=360,dragOffsetX=0,dragOffsetY=0,dragStartX=10,dragStartY=10;
  int resizeAnchorX,resizeAnchorY,resizeBaseWidth=40,resizeBaseHeight=20;
  float resizeStartScale=1f;
  int[] menuBounds(){return new int[]{200,80,240,200};}
  String overlayText(String id){return "";}
  int[] overlayBounds(String id,String text){return overlayBoundsForStoredPosition(id,text,OverlaySettings.x(id),OverlaySettings.y(id),1);}
  int[] overlayBoundsForStoredPosition(String id,String text,int x,int y,int size){return new int[]{x,y,40,20};}
  int[] overlayBaseBounds(String id,int size){return new int[]{0,0,40,20};}
  int clampInt(int v,int min,int max){return Math.max(min,Math.min(max,v));}
  ${methods}
  static void check(boolean value){if(!value)throw new AssertionError();}
  public static void main(String[] args){
    DragHarness screen=new DragHarness();
    check(screen.isUiEditing());
    screen.galleryMode=true;check(!screen.isUiEditing());screen.galleryMode=false;
    screen.adminEditorMode=true;check(!screen.isUiEditing());screen.adminEditorMode=false;
    screen.updateUiDrag(300,100);check(OverlaySettings.x==300 && OverlaySettings.y==100);
    screen.keepOverlaysOutsideMenu();check(OverlaySettings.x==300 && OverlaySettings.y==100);
    screen.finishUiDrag();check(OverlaySettings.x==10 && OverlaySettings.y==10);
    screen.updateUiDrag(300,100);screen.updateUiDrag(500,300);screen.finishUiDrag();
    check(OverlaySettings.x==500 && OverlaySettings.y==300);
    screen.updateUiDrag(500,10);screen.finishUiDrag();check(OverlaySettings.x==10 && OverlaySettings.y==10);
    screen.updateUiDrag(180,100);screen.finishUiDrag();check(OverlaySettings.x==10 && OverlaySettings.y==10);
  }
}`);
  const compile = spawnSync('javac', ['DragHarness.java'], { cwd: directory, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'DragHarness'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(source, /UI Editor - drag to move, drag the corner to resize/);
});

test('Shift opens the menu from gameplay and edits HUD without closing the open menu', (t) => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-ui-shift-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const methods = ['isUiEditorShift', 'updateMenuKey', 'handleMenuKeyPress'].map(name => {
    const match = source.match(new RegExp(`(?:private|public) static (?:boolean|void) ${name}\\([^]*?\\n  }`));
    assert.ok(match, name);
    return match[0];
  }).join('\n');
  fs.writeFileSync(path.join(directory, 'ShiftHarness.java'), `
class InputConstants { static final int KEY_LSHIFT=340, KEY_RSHIFT=344, KEY_ESCAPE=256; }
record KeyEvent(int key) {}
class XLauncherMenuScreen { boolean admin; boolean isAdminMenuMode(){return admin;} }
class ChatScreen {}
class Minecraft { static Minecraft instance=new Minecraft(); static Minecraft getInstance(){return instance;} Object screen; }
class OwnerAccess { static boolean canOpenAdminMenu(){return true;} }
class KeyMapping {
  int key=344; boolean down, clicked;
  boolean isDown(){return down;} boolean consumeClick(){boolean result=clicked;clicked=false;return result;}
  boolean matches(KeyEvent event){return event.key()==key;}
}
public class ShiftHarness {
  static int RIGHT_SHIFT=344, ADMIN_MENU_KEY=296, toggles;
  static KeyMapping menuKey=new KeyMapping();
  static boolean watcherMenuWasDown, hardwareDown;
  static long menuKeyConsumedUntilMs;
  static Object currentScreen(Minecraft client){return client.screen;}
  static boolean isChatOpen(Object client){return ((Minecraft)client).screen instanceof ChatScreen;}
  static int keyCodeFromMapping(KeyMapping mapping){return mapping.key;}
  static boolean isKeyDown(Minecraft client,int key){return hardwareDown;}
  static void releaseConflictingMenuKeyMappings(Minecraft client){}
  static void setMappingDown(KeyMapping mapping,boolean down){mapping.down=down;}
  static void toggleAdminMenu(Minecraft client){}
  static void toggleMenu(Minecraft client){toggles++;client.screen=client.screen==null?new XLauncherMenuScreen():null;}
  ${methods}
  static void check(boolean value){if(!value)throw new AssertionError();}
  public static void main(String[] args){
    Minecraft client=Minecraft.instance;
    check(handleMenuKeyPress(new KeyEvent(344),1));
    check(toggles==1 && client.screen instanceof XLauncherMenuScreen);
    check(!handleMenuKeyPress(new KeyEvent(344),1));
    check(!handleMenuKeyPress(new KeyEvent(340),1));
    hardwareDown=true; watcherMenuWasDown=false; menuKeyConsumedUntilMs=0;
    updateMenuKey(client);
    check(toggles==1 && client.screen!=null && watcherMenuWasDown);
    menuKey.key=75; hardwareDown=false;
    check(handleMenuKeyPress(new KeyEvent(75),1));
    check(toggles==2 && client.screen==null);
    menuKey.key=344; client.screen=new XLauncherMenuScreen();
    ((XLauncherMenuScreen)client.screen).admin=true;
    check(handleMenuKeyPress(new KeyEvent(344),1));
    check(toggles==3 && client.screen==null);
    client.screen=new ChatScreen(); hardwareDown=true; watcherMenuWasDown=false; menuKeyConsumedUntilMs=0;
    menuKey.clicked=true;
    check(!handleMenuKeyPress(new KeyEvent(344),1));
    check(!handleMenuKeyPress(new KeyEvent(ADMIN_MENU_KEY),1));
    updateMenuKey(client);
    check(toggles==3 && client.screen instanceof ChatScreen && !menuKey.clicked && watcherMenuWasDown);
    client.screen=null;
    updateMenuKey(client);
    check(toggles==3); // Holding a key from chat must not open the menu later.
  }
}`);
  const compile = spawnSync('javac', ['ShiftHarness.java'], { cwd: directory, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'ShiftHarness'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});
