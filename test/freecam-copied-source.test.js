'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8').replaceAll('\r', '');

test('copied Freecam motion and speed slider have correct directions and increasing speeds', (t) => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-freecam-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const motion = read('scripts/x-client-java/dev/xlauncher/client/freecam/util/Motion.java')
    .replace(/^package .*;/m, '').replace(/^import .*;\n/gm, '')
    .replace('public class Motion', 'class Motion');
  const ui = read('scripts/build-x-launcher-menu-mod.parts/part-05.jsfrag');
  const sliderMethods = ui.slice(ui.indexOf('  private void updateFreecamSpeedFromMouse('), ui.indexOf('  private void openColorPicker('));
  const harness = `
class Mth { static float sin(float x) { return (float)Math.sin(x); } }
class Vec3 {
  double x,y,z;
  Vec3(double x,double y,double z) { this.x=x; this.y=y; this.z=z; }
  static Vec3 directionFromRotation(float pitch,float yaw) {
    double a=Math.toRadians(yaw); return new Vec3(-Math.sin(a),0,Math.cos(a));
  }
}
class FreeCamera {
  float yaw; boolean forward,back,left,right,up,down,sprint; Vec3 velocity;
  float getYRot(){return yaw;} boolean isSprinting(){return sprint;}
  boolean isForwardKeyDown(){return forward;} boolean isBackwardKeyDown(){return back;}
  boolean isRightKeyDown(){return right;} boolean isLeftKeyDown(){return left;}
  boolean isJumpKeyDown(){return up;} boolean isSneakKeyDown(){return down;}
  void setDeltaMovement(double x,double y,double z){velocity=new Vec3(x,y,z);}
}
${motion}
public class CopiedFreecamCheck {
  static class MenuModules {
    static final int MIN_FREECAM_SPEED=20, MAX_FREECAM_SPEED=800;
    static int freecam;
    static void setFreecamSpeedPercent(int n){freecam=n;}
  }
  static class Key { boolean down; boolean isDown(){return down;} }
  static class Options { Key keyUp=new Key(),keyDown=new Key(),keyLeft=new Key(),keyRight=new Key(),keyJump=new Key(),keyShift=new Key(); }
  static class Minecraft { Options options=new Options(); }
  static class Abilities { boolean mayfly,flying; void setFlyingSpeed(float speed){} }
  static class LocalPlayer { float yaw; double fallDistance; Vec3 velocity; Abilities abilities=new Abilities();
    float getYRot(){return yaw;} Abilities getAbilities(){return abilities;} void setDeltaMovement(Vec3 value){velocity=value;} }
  ${sliderMethods}
  static void near(double actual,double expected){if(Math.abs(actual-expected)>0.00001)throw new AssertionError(actual+" != "+expected);}
  public static void main(String[] args){
    CopiedFreecamCheck ui=new CopiedFreecamCheck();
    for(int width:new int[]{100,120,240,420}){
      int x=34,track=Math.max(80,width-28)-20;
      ui.updateFreecamSpeedFromMouse(x,10,0,width); near(MenuModules.freecam,20);
      ui.updateFreecamSpeedFromMouse(x+track,10,0,width); near(MenuModules.freecam,800);
      int previous=0;
      for(int i=0;i<=100;i++){ui.updateFreecamSpeedFromMouse(x+track*i/100.0,10,0,width);if(MenuModules.freecam<previous)throw new AssertionError();previous=MenuModules.freecam;}
    }
    for(float yaw:new float[]{0,90,180,-90}){
      FreeCamera camera=new FreeCamera(); camera.yaw=yaw; camera.right=true;
      Motion.doMotion(camera,1,1);
      Vec3 right=Vec3.directionFromRotation(0,yaw+90);near(camera.velocity.x,right.x);near(camera.velocity.z,right.z);
      camera.right=false;camera.left=true;Motion.doMotion(camera,1,1);near(camera.velocity.x,-right.x);near(camera.velocity.z,-right.z);
    }
    FreeCamera camera=new FreeCamera();camera.forward=true;camera.right=true;camera.up=true;
    Motion.doMotion(camera,1,1);near(Math.hypot(camera.velocity.x,camera.velocity.z),1);near(camera.velocity.y,1);
    Motion.doMotion(camera,4,4);near(Math.hypot(camera.velocity.x,camera.velocity.z),4);near(camera.velocity.y,4);
    camera.sprint=true;Motion.doMotion(camera,4,4);near(Math.hypot(camera.velocity.x,camera.velocity.z),6);near(camera.velocity.y,4);
  }
}`;
  const file = path.join(directory, 'CopiedFreecamCheck.java');
  fs.writeFileSync(file, harness);
  const compile = spawnSync('javac', ['-d', directory, file], { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'CopiedFreecamCheck'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});
