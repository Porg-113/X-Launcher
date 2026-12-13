'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const ui = fs.readFileSync(path.join(__dirname, '..', 'scripts/build-x-launcher-menu-mod.parts/part-05.jsfrag'), 'utf8');
function method(name) {
  const start = ui.indexOf(`  private ${name}`);
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let end = ui.indexOf('{', start); end < ui.length; end++) {
    if (ui[end] === '{') depth++;
    if (ui[end] === '}' && --depth === 0) return ui.slice(start, end + 1);
  }
  throw Error(name);
}
test('actual editor bounds fit narrow panels and every control can scroll into view', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const methods = ['int[] xrayViewport(', 'int xrayContentY(', 'int xrayContentHeight(', 'int xrayOreColumns(', 'int xrayOreGridHeight(', 'int xrayToggleTop(', 'void clampXrayScroll(', 'int[] xrayToggleBounds(', 'int[] xrayOptionBounds(', 'int[] seedInputBounds(', 'int[] seedApplyBounds('].map(method).join('\n');
  const java = `import java.util.*;
public class XrayLayoutCheck {
  static final int DETAIL_EDITOR_TOP=74;
  static class XraySettings { static String[] ORE_LABELS = new String[18]; }
  boolean seed, seedFocused; int xrayScroll; String xrayScrollModule="";
  int[] box; boolean seedEditor() { return seed; } int[] layout() { return box; }
  int clampInt(int value,int min,int max) { return Math.max(min,Math.min(max,value)); }
  ${methods}
  static void check(boolean ok,String message) { if(!ok) throw new AssertionError(message); }
  void verify() {
    for(boolean mode:new boolean[]{false,true}) for(int width=120;width<=450;width++) for(int height=120;height<=260;height+=5) {
      seed=mode; box=new int[]{0,0,0,0,10,10,width,height};
      xrayScroll=0; clampXrayScroll(); int[] view=xrayViewport();
      check(view[1]+view[3]<=box[5]+height-25,"viewport enters footer");
      List<int[]> controls=new ArrayList<>();
      if(seed) {
        controls.add(seedInputBounds(box[4],box[5],width));
        controls.add(seedApplyBounds(box[4],box[5],width));
        controls.add(new int[]{box[4]+16,xrayContentY(box[5])-14,width-30,9});
      }
      controls.add(new int[]{box[4]+14,xrayContentY(box[5]),width-28,25});
      for(int i=0;i<18;i++) controls.add(xrayOptionBounds(box[4],box[5],width,i));
      if(!seed) for(int i=0;i<6;i++) controls.add(xrayToggleBounds(box[4],box[5],width,i));
      for(int[] a:controls) {
        check(a[0]>view[0] && a[0]+a[2]<view[0]+view[2],"control exceeds horizontal border");
        for(int[] b:controls) if(a!=b) check(!(a[0]<b[0]+b[2]&&a[0]+a[2]>b[0]&&a[1]<b[1]+b[3]&&a[1]+a[3]>b[1]),"controls overlap");
      }
      int lastBottom=controls.stream().mapToInt(r->r[1]+r[3]).max().getAsInt();
      xrayScroll=Integer.MAX_VALUE; clampXrayScroll();
      check(lastBottom-xrayScroll<view[1]+view[3],"last row cannot be reached");
      int max=xrayScroll; xrayScroll=-100; clampXrayScroll();check(xrayScroll==0,"negative scroll");
      xrayScroll=max; clampXrayScroll();check(xrayScroll==max,"unstable clamp");
    }
  }
  public static void main(String[] args) { new XrayLayoutCheck().verify(); }
}`;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-layout-check-'));
  try {
    const source = path.join(directory, 'XrayLayoutCheck.java'); fs.writeFileSync(source, java);
    const compile = spawnSync('javac', ['-d', directory, source], { encoding: 'utf8' }); assert.equal(compile.status, 0, compile.stderr);
    const run = spawnSync('java', ['-cp', directory, 'XrayLayoutCheck'], { encoding: 'utf8' }); assert.equal(run.status, 0, run.stderr);
  } finally {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('xray-layout-check-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
