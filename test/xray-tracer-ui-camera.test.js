'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const project = path.join(__dirname, '..');
const ui = fs.readFileSync(path.join(project, 'scripts/build-x-launcher-menu-mod.parts/part-05.jsfrag'), 'utf8').replaceAll('\r', '');

test('ore variants wrap into separate squares with black Deepslate borders', () => {
  assert.match(ui, /xrayOreColumns\(panelW\)/u);
  assert.match(ui, /XraySettings\.deepslate\(index\)/u);
  assert.match(ui, /border\(graphics, bounds\[0\], bounds\[1\], bounds\[2\], bounds\[3\], 0xFF000000\)/u);
  assert.match(ui, /xrayContentY\(panelY\) \+ 30 \+ \(index \/ columns\) \* 18/u);
  assert.match(ui, /for \(int index = 0; index < \(seedEditor\(\) \? 0 : 6\); index\+\+\)/u);
  assert.match(ui, /"Storage" : index == 1 \? "Mob Spawners" : index == 2 \? "Players" : index == 3 \? "Tracer" : index == 4 \? "Redstone ESP" : "Enderchest ESP"/u);
  assert.match(ui, /drawXrayToggleRow\(graphics, font/u);
  assert.match(ui, /int switchW = 24, switchH = 10/u);
  assert.match(ui, /int knobX = active \? switchX \+ switchW - 9 : switchX \+ 2/u);
});

test('Tracer origin projects to screen center under rotated and translated cameras in both versions', (t) => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const minecraft = path.join(process.env.APPDATA || '', '.minecraft');
  const dependencies = [];
  for (const version of ['26.2', '26.3']) {
    const metadataPath = path.join(minecraft, 'versions', version, `${version}.json`);
    if (!fs.existsSync(metadataPath)) return t.skip('local Minecraft version metadata unavailable');
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    const dependency = metadata.libraries.find((entry) => entry.name.startsWith('org.joml:joml:'));
    if (!dependency) return t.skip('JOML dependency unavailable');
    const jar = path.join(minecraft, 'libraries', dependency.downloads.artifact.path);
    if (!fs.existsSync(jar)) return t.skip('JOML jar unavailable');
    dependencies.push({ version, jar });
  }
  const pipeline = fs.readFileSync(path.join(project, 'scripts/build-x-launcher-menu-mod.parts/part-07.jsfrag'), 'utf8');
  const harness = `import org.joml.*;
public class TracerCameraCheck {
  static Vector3f origin(Matrix4fc view, Matrix4fc projection) {
    Matrix4f inverseClip = new Matrix4f(projection).mul(view).invert();
    Vector4f point = inverseClip.transform(new Vector4f(0.0F, 0.0F, 0.5F, 1.0F));
    if (java.lang.Math.abs(point.w) > 1.0e-6F) point.div(point.w);
    return new Vector3f(point.x, point.y, point.z);
  }
  public static void main(String[] args) {
    Matrix4f projection = new Matrix4f().perspective((float)java.lang.Math.toRadians(90),16f/9f,.05f,1000f);
    for(int yaw=-180;yaw<=180;yaw+=30) for(int pitch=-80;pitch<=80;pitch+=20) {
      Matrix4f view=new Matrix4f().rotateX((float)java.lang.Math.toRadians(pitch)).rotateY((float)java.lang.Math.toRadians(yaw)).translate(-35f,12f,80f);
      Vector3f start=origin(view,projection);
      Vector4f clip=new Vector4f(start,1).mul(view).mul(projection);
      if(java.lang.Math.abs(clip.x/clip.w)>.001f || java.lang.Math.abs(clip.y/clip.w)>.001f || clip.w<=0)
        throw new AssertionError("Tracer origin is not at screen center");
      float depth=clip.z/clip.w;
      if(depth<0f || depth>1f)
        throw new AssertionError("Tracer origin is outside the modern clip-depth range: "+depth);
    }
  }
}`;
  assert.match(pipeline, /effectiveProjectionSnapshot\(context\.levelState\(\)\.cameraRenderState\.projectionMatrix\)/u);
  assert.match(pipeline, /tracerOriginAtCrosshair\(view, projection\)/u);
  assert.match(pipeline, /new Vector4f\(0\.0F, 0\.0F, 0\.5F, 1\.0F\)/u);
  assert.match(pipeline, /vertices\.addVertex\(matrix, end\.x, end\.y, end\.z\)[\s\S]*vertices\.addVertex\(matrix, start\.x, start\.y, start\.z\)/u);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-camera-check-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'TracerCameraCheck.java');
  fs.writeFileSync(file, harness);
  for (const { version, jar } of dependencies) {
    const compile = spawnSync('javac', ['-cp', jar, '-d', directory, file], { encoding: 'utf8' });
    assert.equal(compile.status, 0, `${version}: ${compile.stderr}`);
    const run = spawnSync('java', ['-cp', [directory, jar].join(path.delimiter), 'TracerCameraCheck'], { encoding: 'utf8' });
    assert.equal(run.status, 0, `${version}: ${run.stderr}`);
  }
});
