const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.join(__dirname, '..');

function loadLauncherClass() {
  const source = ['part-01.jsfrag', 'part-02.jsfrag', 'part-03.jsfrag', 'part-04.jsfrag']
    .map((name) => fs.readFileSync(path.join(projectRoot, 'app.parts', name), 'utf8'))
    .join('')
    // Do not bootstrap the renderer while unit testing its pose helpers.
    .replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;');

  return new Function(source)();
}

test('dashboard has no random pose and returns a dragged turn after five seconds', () => {
  const Launcher = loadLauncherClass();
  const animator = Object.create(Launcher.prototype);
  const frontPose = animator.getDashboardSkinPose(0);
  const turnedPose = animator.getDashboardSkinPose(0, { modelTurn: 0.8 });
  assert.equal(frontPose.modelOffsetX, 0);
  assert.equal(turnedPose.modelTurn, 0.8);
  assert.ok(turnedPose.capeOffsetX < 0);
  assert.equal(Object.hasOwn(turnedPose, 'rootPosition'), false);
  assert.equal(Object.hasOwn(turnedPose, 'modelPosition'), false);

  animator.dashboardSkinTurn = Math.PI * 6.4;
  animator.dashboardSkinDragging = false;
  animator.dashboardSkinReturnAt = 6000;
  animator.dashboardSkinReturnTarget = Math.PI * 6;
  animator.dashboardSkinTurnLastUpdatedAt = 5900;
  assert.equal(animator.getDashboardSkinTurn(5999), Math.PI * 6.4);
  assert.ok(animator.getDashboardSkinTurn(6000) < Math.PI * 6.4);

  const rendererSource = fs.readFileSync(path.join(projectRoot, 'app.parts', 'part-03.jsfrag'), 'utf8');
  assert.doesNotMatch(rendererSource, /getDashboardSkinSideForceAnimation/u);
  assert.doesNotMatch(rendererSource, /getDashboardSkinSecondaryAnimationDelay/u);
  assert.doesNotMatch(rendererSource, /frontWidth/u);
  assert.match(rendererSource, /this\.dashboardSkinReturnTarget = Math\.round\(this\.dashboardSkinTurn \/ \(Math\.PI \* 2\)\) \* \(Math\.PI \* 2\);/u);
  assert.match(rendererSource, /this\.dashboardSkinTurn = this\.dashboardSkinDragStartTurn \+ turnDelta;/u);
  assert.match(rendererSource, /this\.dashboardSkinRenderedTurn = turn;/u);
});

test('active cape selection resolves cached preview data for both player previews', () => {
  const Launcher = loadLauncherClass();
  const launcher = Object.create(Launcher.prototype);
  launcher.capeConfig = {
    activeCapeId: 'current-cape',
    custom: [],
    official: [{ id: 'current-cape', previewDataUrl: 'data:image/png;base64,cape' }]
  };

  assert.equal(launcher.getActiveCape()?.id, 'current-cape');
  assert.equal(launcher.getActiveCapeTextureSource(), 'data:image/png;base64,cape');

  const rendererSource = fs.readFileSync(path.join(projectRoot, 'app.parts', 'part-03.jsfrag'), 'utf8');
  const mainSource = fs.readFileSync(path.join(projectRoot, 'src', 'main.parts', 'part-02.jsfrag'), 'utf8');
  assert.doesNotMatch(rendererSource, /drawNameplate\(headBox\)/u);
  assert.doesNotMatch(rendererSource, /showNameplate: true/u);
  assert.match(rendererSource, /const isSlim = this\.isSlimSkinModel\(activeSkin\);/u);
  assert.match(rendererSource, /setupDashboardSkinDragControls/u);
  assert.match(rendererSource, /const capeScale = 0\.78;/u);
  assert.match(rendererSource, /const capeWidth = 10 \* capeScale;/u);
  assert.match(rendererSource, /const capeHeight = 16 \* capeScale;/u);
  assert.match(rendererSource, /depthScale: 0\.2/u);
  assert.match(mainSource, /officialWithPreviews/u);
});

test('dashboard selects slim or wide geometry from the active skin metadata', () => {
  const Launcher = loadLauncherClass();
  const launcher = Object.create(Launcher.prototype);

  assert.equal(launcher.isSlimSkinModel({ height: 64, variant: 'slim' }), true);
  assert.equal(launcher.isSlimSkinModel({ height: 64, variant: 'SLIM' }), true);
  assert.equal(launcher.isSlimSkinModel({ height: 64, model: 'slim' }), true);
  assert.equal(launcher.isSlimSkinModel({ height: 64, metadata: { model: 'slim' } }), true);
  assert.equal(launcher.isSlimSkinModel({ height: 64, variant: 'classic' }), false);
  assert.equal(launcher.isSlimSkinModel({ height: 64, variant: 'wide' }), false);
  assert.equal(launcher.isSlimSkinModel({ height: '32', variant: 'slim' }), false);
});

test('dashboard keeps its transparent background and paints blank cape pixels black', () => {
  const stylesheet = fs.readFileSync(path.join(projectRoot, 'styles.css'), 'utf8');
  const modernStylesheet = fs.readFileSync(path.join(projectRoot, 'modern-launcher.css'), 'utf8');
  const rendererSource = fs.readFileSync(path.join(projectRoot, 'app.parts', 'part-03.jsfrag'), 'utf8');
  assert.doesNotMatch(stylesheet, /dashboard-voxel-overworld-v1\.png/u);
  assert.match(stylesheet, /font-family: 'Minecraft';/u);
  assert.match(rendererSource, /sourceContext\.fillStyle = '#000000';/u);
  assert.match(rendererSource, /this\.dashboardSkinReturnAt = 0;/u);
  assert.match(modernStylesheet, /#dashboard \.dashboard-skin-canvas[\s\S]*?aspect-ratio: auto;/u);
  assert.match(modernStylesheet, /#dashboard \.dashboard-skin-canvas[\s\S]*?filter: saturate\(1\.32\) contrast\(1\.08\)/u);
});

test('performance mode uses static 2D skins and disables model interaction', () => {
  const Launcher = loadLauncherClass();
  const launcher = Object.create(Launcher.prototype);
  launcher.dashboardSkinAnimationsEnabled = true;
  launcher.lowPerformanceMode = false;
  assert.equal(launcher.isDashboardSkinAnimationsEnabled(), true);
  launcher.dashboardSkinAnimationsEnabled = false;
  assert.equal(launcher.isDashboardSkinAnimationsEnabled(), false);
  launcher.dashboardSkinAnimationsEnabled = true;
  launcher.lowPerformanceMode = true;
  assert.equal(launcher.isDashboardSkinAnimationsEnabled(), false);

  const mainSource = fs.readFileSync(path.join(projectRoot, 'app.parts', 'part-01.jsfrag'), 'utf8');
  const rendererSource = fs.readFileSync(path.join(projectRoot, 'app.parts', 'part-03.jsfrag'), 'utf8');
  const markup = fs.readFileSync(path.join(projectRoot, 'index.html'), 'utf8');
  assert.match(markup, /id="low-performance-mode-toggle"/u);
  assert.match(mainSource, /this\.disposeDashboardSkinViewer\(\);/u);
  assert.match(mainSource, /prepareLowPerformanceStartup/u);
  assert.match(rendererSource, /renderSkinFrontPreviewCanvas\(canvas, activeSkin, 22\)/u);
  assert.match(rendererSource, /!this\.isDashboardSkinAnimationsEnabled\(\) \|\| event\.button !== 0/u);
  assert.doesNotMatch(rendererSource, /showNameplate: true/u);
});
