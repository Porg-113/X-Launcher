'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

test('camera teardown restores the original player input even after packet reference changes', (t) => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'freecam-restoration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const source = fs.readFileSync(path.join(__dirname, '../scripts/x-client-java/dev/xlauncher/client/freecam/Freecam.java'), 'utf8')
    .replace(/^package .*;\r?\n/m, '').replace(/^import .*;\r?\n/gm, '')
    .replace('dev.xlauncher.client.freecam.config.model.Perspective.FIRST_PERSON', '"FIRST_PERSON"');
  const harness = `
import java.util.function.BooleanSupplier;
enum CameraType { FIRST_PERSON, THIRD_PERSON }
record Input(boolean forward,boolean back,boolean left,boolean right,boolean jump,boolean shift,boolean sprint) {}
class ClientInput { Input keyPresses=new Input(false,false,false,false,false,false,false); }
class LocalPlayer { ClientInput input=new ClientInput(); boolean isRemoved(){return false;} }
class ClientLevel {}
class Options {
  CameraType type=CameraType.THIRD_PERSON;
  CameraType getCameraType(){return type;} void setCameraType(CameraType value){type=value;}
}
class Gui { Object screen(){return null;} }
class Minecraft {
  static final Minecraft instance=new Minecraft(); static Minecraft getInstance(){return instance;}
  LocalPlayer player=new LocalPlayer(); ClientLevel level=new ClientLevel();
  Options options=new Options(); Gui gui=new Gui(); boolean smartCull=true; Object camera=player;
  boolean isPaused(){return false;} void setCameraEntity(Object value){camera=value;} Object getCameraEntity(){return camera;}
}
class FreeCamera {
  boolean spawned;
  FreeCamera(int id,BooleanSupplier input){}
  void copyPosition(LocalPlayer player){} void applyPerspective(String p,boolean collision){}
  void spawn(){spawned=true;} void despawn(){spawned=false;}
}
public class PlayerRestorationCheck {
  static void check(boolean ok){if(!ok)throw new AssertionError();}
  public static void main(String[] args){
    Minecraft mc=Minecraft.getInstance();LocalPlayer body=mc.player;ClientInput original=body.input;
    Freecam.update(true,1);FreeCamera camera=Freecam.getFreeCamera();
    check(mc.camera==camera && body.input!=original && camera.spawned);
    mc.camera=new Object();body.input=new ClientInput();
    Freecam.onDisconnect();
    check(mc.camera==body && body.input==original && !camera.spawned && !Freecam.isEnabled());
    check(mc.smartCull && mc.options.type==CameraType.THIRD_PERSON);
    Freecam.onDisconnect();check(body.input==original && mc.camera==body);
    Freecam.update(true,1);mc.player=new LocalPlayer();mc.level=new ClientLevel();ClientInput replacement=mc.player.input;
    Freecam.onDisconnect();check(mc.camera==mc.player && mc.player.input==replacement && body.input==original);
  }
}`;
  const cameraFile = path.join(directory, 'Freecam.java');
  const harnessFile = path.join(directory, 'PlayerRestorationCheck.java');
  fs.writeFileSync(cameraFile, source);
  fs.writeFileSync(harnessFile, harness);
  const compile = spawnSync('javac', ['-d', directory, cameraFile, harnessFile], { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'PlayerRestorationCheck'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});
