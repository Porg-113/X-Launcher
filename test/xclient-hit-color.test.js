'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const readSplitSource = require('./read-split-source');
const source = readSplitSource(path.join(__dirname, '../scripts/build-x-launcher-menu-mod.js'));

test('Hit Color changes damaged player overlays and preserves vanilla mob and white overlays', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-hit-color-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  for (const name of ['HitColorSettings', 'mixin/XClientHitColorMixin', 'mixin/XClientHitColorTextureMixin']) {
    const key = `'dev/xlauncher/client/${name}.java': String.raw\``;
    const java = source.split(key)[1].split('\n`,')[0]
      .replace(/^package .*;$/gm, '').replace(/^import .*;$/gm, '')
      .replace(/@(?:Mixin|Inject)\([^\n]*\)\s*/g, '')
      .replace(/@(?:Shadow|Unique)\s*/g, '')
      .replaceAll('org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable', 'CallbackInfoReturnable');
    fs.writeFileSync(path.join(directory, `${path.basename(name)}.java`), java);
  }
  fs.writeFileSync(path.join(directory, 'HitColorHarness.java'), `
import java.util.*;
class XClientColorModes {
  static int rgb=0x1234EF, alpha=77;
  static int resolve(String target,int fallback){return rgb;}
  static int opacity(String target){return alpha;}
}
class XLauncherMenuClient { static boolean enabled=true; static boolean isModuleEnabled(String id){return enabled;} }
class LivingEntityRenderer {}
class LivingEntityRenderState { boolean hasRedOverlay; }
class AvatarRenderState extends LivingEntityRenderState {}
class OverlayTexture { static int u(float value){return (int)(value*15);} static int pack(int u,int v){return u|(v<<16);} }
class CallbackInfoReturnable<T> { T value; void setReturnValue(T result){value=result;} }
class Pixels {
  int[][] data=new int[16][16]; boolean isClosed(){return false;}
  void setPixel(int x,int y,int color){data[y][x]=color;}
}
class DynamicTexture { Pixels pixels=new Pixels(); int uploads; Pixels getPixels(){return pixels;} void upload(){uploads++;} }
public class HitColorHarness {
  static void check(boolean value){if(!value)throw new AssertionError();}
  public static void main(String[] args) throws Exception {
    check(HitColorSettings.overlayPixel()==0xB21234EF);
    XClientColorModes.alpha=255; check(HitColorSettings.overlayPixel()==0x001234EF);
    XClientColorModes.alpha=77;
    var method=XClientHitColorMixin.class.getDeclaredMethod("xclient$playerHitColor",LivingEntityRenderState.class,float.class,CallbackInfoReturnable.class);
    method.setAccessible(true);
    AvatarRenderState player=new AvatarRenderState(); player.hasRedOverlay=true;
    CallbackInfoReturnable<Integer> result=new CallbackInfoReturnable<>();
    method.invoke(null,player,0.4f,result);
    check(result.value==OverlayTexture.pack(6,HitColorSettings.OVERLAY_ROW));
    player.hasRedOverlay=false; result.value=null; method.invoke(null,player,0f,result); check(result.value==null);
    LivingEntityRenderState mob=new LivingEntityRenderState(); mob.hasRedOverlay=true;
    method.invoke(null,mob,0f,result); check(result.value==null);
    player.hasRedOverlay=true; XLauncherMenuClient.enabled=false;
    method.invoke(null,player,0f,result); check(result.value==null);
    XLauncherMenuClient.enabled=true;
    XClientHitColorTextureMixin textureMixin=new XClientHitColorTextureMixin(){};
    var textureField=XClientHitColorTextureMixin.class.getDeclaredField("texture"); textureField.setAccessible(true);
    DynamicTexture texture=new DynamicTexture(); textureField.set(textureMixin,texture);
    for(int[] row:texture.pixels.data)Arrays.fill(row,0xDEADBEEF);
    var update=XClientHitColorTextureMixin.class.getDeclaredMethod("xclient$updateHitColor",CallbackInfoReturnable.class); update.setAccessible(true);
    update.invoke(textureMixin,new CallbackInfoReturnable<>());
    update.invoke(textureMixin,new CallbackInfoReturnable<>());
    check(texture.uploads==1);
    for(int y=0;y<16;y++)for(int x=0;x<16;x++)check(texture.pixels.data[y][x]==(y==6?0xB21234EF:0xDEADBEEF));
    XClientColorModes.rgb=0xFFFF00;
    update.invoke(textureMixin,new CallbackInfoReturnable<>()); check(texture.uploads==2 && texture.pixels.data[6][0]==0xB2FFFF00);
    XLauncherMenuClient.enabled=false; XClientColorModes.rgb=0xFFFFFF;
    update.invoke(textureMixin,new CallbackInfoReturnable<>()); check(texture.uploads==2);
  }
}`);
  const files = fs.readdirSync(directory).filter(name => name.endsWith('.java'));
  const compile = spawnSync('javac', files, { cwd: directory, encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'HitColorHarness'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(source, /openColorPicker\("hitcolor", "Hit Color", HitColorSettings\.DEFAULT_COLOR\)/);
  assert.match(source, /'XClientHitColorMixin'/);
  assert.match(source, /'XClientHitColorTextureMixin'/);
});
