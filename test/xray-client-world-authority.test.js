const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');
const test = require('node:test');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('Xray only scans FULL chunks already present in ClientLevel', () => {
  assert.match(source, /getChunk\(coordinate\.x\(\), coordinate\.z\(\), ChunkStatus\.FULL, false\)/u);
  assert.doesNotMatch(source, /new (?:Fake|Virtual)World/u);
});

test('cached Xray geometry carries provenance for validation against current chunks', () => {
  assert.match(source, /BlockState state = section\.getBlockState\(x, y, z\)/u);
  assert.match(source, /Target\.block\(pos, state/u);
  assert.match(source, /record Target\(AABB box, float r, float g, float b, List<BlockSample> samples, int growType\)/u);
  assert.match(source, /record BlockSample\(BlockPos pos, BlockState state, ChunkStamp stamp\)/u);
  assert.match(source, /sample\.state\.equals\(chunk\.getBlockState\(pos\)\)/u);
});

test('Xray combines ores, grouped storage and mob spawners in one scanner', () => {
  assert.match(source, /"Storage"/u);
  assert.match(source, /"Mob Spawners"/u);
  assert.match(source, /scanStorage && isStorageContainer\(state\)/u);
  assert.match(source, /scanOresInChunk\(client, chunk, chunkX, chunkZ, pendingBlockTargets\)/u);
  assert.match(source, /XraySettings\.ore\(index\)/u);
  assert.match(source, /XraySettings\.players\(\)/u);
  assert.match(source, /entity instanceof Player && entity != playerEntity/u);
});

test('Xray derives targets only from client-loaded chunk block data', () => {
  const pipeline = source.slice(source.indexOf("'dev/xlauncher/client/EspRenderPipeline26.java'"), source.indexOf('const fabricApiStub'));
  assert.match(pipeline, /section\.maybeHas\(state -> targetColor\(state\) != 0\)/u);
  assert.doesNotMatch(pipeline, /ClientPlayNetworking|ServerPlayNetworking|sendCommand|HttpClient|URL\(/u);
});

test('world outlines render after terrain passes without a depth attachment', () => {
  assert.match(source, /LevelRenderEvents\.END_MAIN\.register\(EspRenderPipeline26::draw\)/u);
  assert.match(source, /withDepthStencilState\(Optional\.empty\(\)\)/u);
  assert.match(source, /"X Client ESP",color,Optional\.empty\(\),null,OptionalDouble\.empty\(\)/u);
  assert.match(source, /for \(Target target : players\) outline\(matrix, vertices, target\)/u);
});

test('ore squares remain compact inside a clipped, scrollable editor', () => {
  assert.match(source, /index < XraySettings\.ORE_LABELS\.length; index\+\+/u);
  assert.match(source, /border\(graphics, bounds\[0\], bounds\[1\], bounds\[2\], bounds\[3\], color\)/u);
  assert.match(source, /Math\.min\(14, \(availableW - \(columns - 1\) \* gap\) \/ columns\)/u);
  assert.match(source, /clampXrayScroll/u);
  assert.match(source, /graphics\.enableScissor\(view\[0\]/u);
  assert.match(source, /finally \{ graphics\.disableScissor\(\)/u);
});

test('storage, redstone and ender chests have independent filters', () => {
  assert.match(source, /scanEnderChests && state\.is\(Blocks\.ENDER_CHEST\)/u);
  assert.match(source, /scanRedstone && isRedstoneComponent\(state\)/u);
  const storage = source.slice(source.indexOf('private static boolean isStorageContainer('), source.indexOf('private static boolean isRedstoneComponent('));
  assert.match(storage, /shulker_box/u);
  assert.doesNotMatch(storage, /ender_chest|hopper|furnace|dispenser|brewing_stand/u);
});

test('world changes refresh only the affected chunk without restarting the ore scan', () => {
  assert.match(source, /XLauncherMenuClient\.onRealWorldDataChanged\("unloaded"/u);
  assert.match(source, /static synchronized void markWorldDataDirty\(String reason, int chunkX, int chunkZ, Object world\)/u);
  const invalidation = source.slice(source.indexOf('  static synchronized void markWorldDataDirty('), source.indexOf('  static int maxRangeChunks()'));
  assert.match(invalidation, /dirtyChunks\.add\(key\)/u);
  assert.doesNotMatch(invalidation, /blockTargets = List\.of|beginScan\(/u);
  assert.match(invalidation, /"unloaded"\.equals\(reason\) \|\| "received"\.equals\(reason\)/u);
  assert.match(source, /pendingBlockTargets\.removeIf\(target -> inChunk\(target, key\.x\(\), key\.z\(\)\)\)/u);
  assert.match(source, /if \(scanActive\) processScanBatch\(client, now\);\s*refreshDirtyChunks\(client\)/u);
  assert.doesNotMatch(source, /if \(isStillAuthoritative\(clientLevel\(\), target\)\) outline/u);
});

test('Tracer shares the validated snapshot, is bounded, and defaults to saved OFF', () => {
  assert.match(source, /List<Target> blocks = validBlockTargets\(client, blockTargets\)/u);
  assert.match(source, /tracerTargets\(blocks, camera\)/u);
  assert.match(source, /MAX_TRACERS = 128/u);
  assert.match(source, /values\.getProperty\("tracer", "false"\)/u);
  assert.match(source, /values\.setProperty\("tracer", Boolean\.toString\(tracer\)\)/u);
  assert.match(source, /Matrix4f projection = effectiveProjectionSnapshot\(context\.levelState\(\)\.cameraRenderState\.projectionMatrix\)/u);
  assert.match(source, /tracerOriginAtCrosshair\(view, projection\)/u);
  assert.match(source, /captureEffectiveProjection\(Matrix4fc projection\)/u);
  assert.match(source, /XLauncherProjectionMatrixMixin/u);
  assert.match(source, /new Vector4f\(0\.0F, 0\.0F, 0\.5F, 1\.0F\)/u);
  const tracer = source.slice(source.indexOf('  private static double tracerDistance('), source.indexOf('  private static void outline('));
  assert.doesNotMatch(tracer, /getChunk|getBlockState|scanOresInChunk/u);
});

test('More Chunks uses the same non-loading FULL-chunk authority check', () => {
  assert.match(source, /static boolean hasChunk\(ClientLevel level, int x, int z\)/u);
  assert.match(source, /return level\.getChunkSource\(\)\.getChunk\(x, z, ChunkStatus\.FULL, false\) != null;/u);
  assert.doesNotMatch(source, /for \(String name : new String\[\] \{ "hasChunk", "hasChunkAt"/u);
});

test('Freecam calls the copied controller without the old detached-camera implementation', () => {
  const official = fs.readFileSync(path.join(__dirname, '..', 'scripts/build-x-launcher-menu-mod.parts/part-04.jsfrag'), 'utf8');
  assert.match(official, /dev\.xlauncher\.client\.freecam\.Freecam\.update\(/u);
  assert.doesNotMatch(official, /freezePlayerMovement|applyDetachedCamera|handleFreecamMouseMovement|updateFreecamChunkCenter/u);
});

test('Freecam does not add remote attack, use, or camera-position picking', () => {
  assert.doesNotMatch(source, /XLauncherFreecamInteractionMixin/u);
  assert.doesNotMatch(source, /XLauncherFreecamPickMixin/u);
  assert.doesNotMatch(source, /handleFreecamAttack|handleFreecamUse|beginFreecamPick/u);
});

test('Copied Freecam does not override Sodium chunk scheduling', () => {
  const official = fs.readFileSync(path.join(__dirname, '..', 'scripts/build-x-launcher-menu-mod.parts/part-04.jsfrag'), 'utf8');
  assert.doesNotMatch(official, /updateFreecamChunkRendering|previousSodiumChunkDeferMode|chunkBuildDeferMode/u);
});
