'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));
const pipeline = source.slice(source.indexOf("'dev/xlauncher/client/EspRenderPipeline26.java'"));

function method(signature) {
  const start = pipeline.indexOf(signature);
  assert.ok(start >= 0, signature);
  let depth = 0;
  for (let cursor = pipeline.indexOf('{', start); cursor < pipeline.length; cursor++) {
    if (pipeline[cursor] === '{') depth++;
    if (pipeline[cursor] === '}' && --depth === 0) return pipeline.slice(start, cursor + 1);
  }
  throw new Error(`Unclosed method: ${signature}`);
}

test('actual Java scanner detects every ore and updates chests without clearing unrelated targets', (t) => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const methods = [
    'private static int currentScanMask(',
    'private static boolean inChunk(', 'private static void refreshDirtyChunks(',
    'private static void scanOresInChunk(', 'private static int oreIndex(',
    'private static int targetColor(BlockState state) {', 'private static int targetColor(BlockState state, int growType) {',
    'private static int growType(', 'private static boolean isStorageContainer(',
    'private static boolean isRedstoneComponent(', 'private static boolean addBlockTarget(', 'private static boolean withinScanRange(',
    'private static List<Target> publishTargets(',
    'private static List<Target> validBlockTargets(', 'static synchronized void markWorldDataDirty(',
    'private static double tracerDistance(', 'private static List<Target> tracerTargets('
  ].map(method).join('\n');
  const blocks = [...new Set([...methods.matchAll(/Blocks\.([A-Z_]+)/gu)].map((match) => match[1]))];
  const harness = `
import java.util.*;
import java.util.function.Predicate;
public class XrayScannerCheck {
  static final int MAX_BLOCK_TARGETS = 20000, MAX_CHUNKS_PER_FRAME = 8, MAX_TRACERS = 128;
  static final long SCAN_BUDGET_NANOS = Long.MAX_VALUE / 4;
  static final Set<ChunkKey> dirtyChunks = new LinkedHashSet<>();
  static final Map<ChunkKey,Long> chunkRevisions = new HashMap<>();
  static Object scanLevel;
  static int scanMask=1, scanCenterX, scanCenterZ, scanRange=20;
  static List<Target> blockTargets = List.of();
  static ArrayList<Target> pendingBlockTargets = new ArrayList<>();
  static boolean[] scanOres = new boolean[18];
  static int scanGrowMask;
  static boolean scanStorage = true, scanSpawners, scanRedstone, scanEnderChests;
  static double scanOriginX, scanOriginZ, scanRadiusSquared = 1000000;
  static record ChunkKey(int x, int z) {}
  static record BlockPos(int x, int y, int z) { int getX() { return x; } int getY() { return y; } int getZ() { return z; } }
  static class AABB {
    final double minX, maxX, minY, maxY, minZ, maxZ;
    AABB(BlockPos p) { minX=p.x()-.025; maxX=p.x()+1.025; minY=p.y()-.025; maxY=p.y()+1.025; minZ=p.z()-.025; maxZ=p.z()+1.025; }
    AABB(double minX,double minY,double minZ,double maxX,double maxY,double maxZ) { this.minX=minX;this.minY=minY;this.minZ=minZ;this.maxX=maxX;this.maxY=maxY;this.maxZ=maxZ; }
    AABB inflate(double value) { return new AABB(minX-value,minY-value,minZ-value,maxX+value,maxY+value,maxZ+value); }
  }
  static record ChunkStamp(Object world,LevelChunk chunk,long revision) {}
  static record BlockSample(BlockPos pos,BlockState state,ChunkStamp stamp) {}
  static record Target(AABB box, float r, float g, float b, List<BlockSample> samples, int growType) {
    static Target block(BlockPos p, BlockState s, ChunkStamp stamp, int growType, float r, float g, float b) { return new Target(new AABB(p),r,g,b,List.of(new BlockSample(p,s,stamp)),growType); }
    static Target block(BlockPos p, BlockState s, float r, float g, float b) { return new Target(new AABB(p),r,g,b,List.of(new BlockSample(p,s,new ChunkStamp(null,null,0))),0); }
  }
  static class Vec3 { final double x,y,z; Vec3(double x,double y,double z) { this.x=x;this.y=y;this.z=z; } }
  static class Blocks { ${blocks.map((name) => `static final String ${name} = "${name.toLowerCase()}";`).join('\n')} }
  static class BlockState {
    final String block;
    BlockState(String block) { this.block=block; }
    boolean is(String value) { return block.equals(value); }
    String getBlock() { return block; }
    public boolean equals(Object other) { return other instanceof BlockState s && block.equals(s.block); }
    public int hashCode() { return block.hashCode(); }
  }
  static class BuiltInRegistries {
    static final BuiltInRegistries BLOCK = new BuiltInRegistries();
    Key getKey(String value) { return new Key(value); }
    record Key(String value) { String getPath() { return value; } }
  }
  static class XraySettings {
    static final int[] ORE_COLORS = {0xFF42474D,0xFFC87549,0xFFFFC928,0xFFD8D1BF,0xFFFF3030,0xFF20E8FF,0xFF22D66F,0xFF6B5148,0xFF345CFF,0xFFFFF3DF,0xFF42474D,0xFFC87549,0xFFFFC928,0xFFD8D1BF,0xFFFF3030,0xFF20E8FF,0xFF22D66F,0xFF345CFF};
    static final int STORAGE_COLOR=0xFFFF9418, ENDER_CHEST_COLOR=0xFFFF3030, HOPPER_COLOR=0xFFFF69B4, SPAWNER_COLOR=0xFFB45CFF;
    static int scanMask() { return 1; }
  }
  static class GrowSettings {
    static final int LARGE_AMETHYST=1,CHUNK_OUTLINE=16;
    static boolean chunkOutline() { return false; }
    static final int LARGE_AMETHYST_COLOR=0xFFC77DFF,KELP_COLOR=0xFF35C96E,BAMBOO_COLOR=0xFFE7D447,JUNGLE_VINES_COLOR=0xFF4DBD55;
    static int scanMask() { return 0; }
  }
  static class MenuModules { static boolean enabled(String id) { return id.equals("xray"); } }
  static class OwnerAccess { static boolean hasPermission() { return false; } }
  static boolean enabled(String id) { return MenuModules.enabled(id); }
  static class LevelChunkSection {
    final Map<Integer,BlockState> states = new HashMap<>();
    BlockState getBlockState(int x,int y,int z) { return states.getOrDefault(x+y*16+z*256,new BlockState("air")); }
    boolean hasOnlyAir() { return states.isEmpty(); }
    boolean maybeHas(Predicate<BlockState> test) { return states.values().stream().anyMatch(test); }
  }
  static class LevelChunk {
    final LevelChunkSection section = new LevelChunkSection();
    LevelChunkSection[] getSections() { return new LevelChunkSection[]{section}; }
    BlockState getBlockState(BlockPos p) { return section.getBlockState(p.x()&15,p.y()&15,p.z()&15); }
  }
  static class ChunkStatus { static final ChunkStatus FULL = new ChunkStatus(); }
  static class Minecraft { Level level = new Level(); }
  static class Level {
    final Map<ChunkKey,LevelChunk> chunks = new HashMap<>();
    Level getChunkSource() { return this; }
    int getMinY() { return -64; }
    int getMaxY() { return 320; }
    int getSectionYFromSectionIndex(int index) { return -4; }
    LevelChunk getChunk(int x,int z,ChunkStatus status,boolean create) {
      check(!create,"scanner attempted to load a chunk"); return chunks.get(new ChunkKey(x,z));
    }
  }
  ${methods}
  static void check(boolean ok,String message) { if(!ok) throw new AssertionError(message); }
  public static void main(String[] args) {
    Minecraft client = new Minecraft();
    scanLevel=client.level;
    LevelChunk chunk = new LevelChunk();
    List<String> ores = List.of(${blocks.filter((name) => name.endsWith('_ORE') || name === 'ANCIENT_DEBRIS').map((name) => `Blocks.${name}`).join(',')});
    Arrays.fill(scanOres,true);
    for(int i=0;i<ores.size();i++) chunk.section.states.put(i,new BlockState(ores.get(i)));
    ArrayList<Target> targets = new ArrayList<>();
    scanOresInChunk(client,chunk,0,0,targets);
    check(targets.size()==ores.size(),"missing ore variants: "+targets.size());
    for(String ore:ores) check(targetColor(new BlockState(ore))==XraySettings.ORE_COLORS[oreIndex(new BlockState(ore))],"incorrect ore color");
    for(int type=0;type<scanOres.length;type++) {
      Arrays.fill(scanOres,false);scanOres[type]=true;
      for(String ore:ores) check((targetColor(new BlockState(ore))!=0)==(oreIndex(new BlockState(ore))==type),"ore selection leaked into a different variant");
    }
    Arrays.fill(scanOres,false);
    targets.clear(); scanOresInChunk(client,chunk,0,0,targets);
    check(targets.isEmpty(),"disabled ores still rendered");
    check(targetColor(new BlockState(Blocks.ENDER_CHEST))==0,"storage leaked ender chest");
    for(String name:List.of("hopper","furnace","dispenser","redstone_wire","brewing_stand"))
      check(targetColor(new BlockState(name))==0,"storage leaked technical block: "+name);
    for(String name:List.of("chest","trapped_chest","barrel","white_shulker_box","copper_chest"))
      check(targetColor(new BlockState(name))==XraySettings.STORAGE_COLOR,"missing storage: "+name);
    scanStorage=false; scanEnderChests=true;
    check(targetColor(new BlockState(Blocks.ENDER_CHEST))==XraySettings.ENDER_CHEST_COLOR,"ender chest filter");
    check(targetColor(new BlockState("chest"))==0,"ender filter leaked storage");
    scanEnderChests=false; scanRedstone=true;
    for(String name:List.of("hopper","redstone_wire","repeater","observer","piston","lever","crafter"))
      check(targetColor(new BlockState(name))==0xFFFF3030,"missing redstone: "+name);
    check(targetColor(new BlockState(Blocks.REDSTONE_ORE))==0,"redstone ESP leaked ore");
    check(targetColor(new BlockState(Blocks.ENDER_CHEST))==0,"redstone ESP leaked ender chest");
    scanStorage=true; scanRedstone=false;
    Target unchanged=Target.block(new BlockPos(-1,0,-1),new BlockState("chest"),1,1,1);
    Target changed=Target.block(new BlockPos(0,0,0),new BlockState("chest"),1,1,1);
    check(inChunk(unchanged,-1,-1),"negative chunk edge classification");
    blockTargets=List.of(unchanged,changed);
    pendingBlockTargets=new ArrayList<>(blockTargets);
    LevelChunk storage=new LevelChunk(); storage.section.states.put(0,new BlockState("chest"));
    client.level.chunks.put(new ChunkKey(0,0),storage);
    for(int i=0;i<20;i++) {
      dirtyChunks.add(new ChunkKey(0,0)); refreshDirtyChunks(client);
      check(blockTargets.size()==2 && blockTargets.contains(unchanged),"chest flicker on update");
      check(pendingBlockTargets.size()==2,"scan progress lost or duplicate targets");
    }
    storage.section.states.clear(); dirtyChunks.add(new ChunkKey(0,0)); refreshDirtyChunks(client);
    check(blockTargets.equals(List.of(unchanged)),"removed chest remains visible");
    client.level.chunks.clear(); dirtyChunks.add(new ChunkKey(-1,-1)); refreshDirtyChunks(client);
    check(blockTargets.isEmpty(),"unloaded chunk remains visible");
    client.level.chunks.put(new ChunkKey(0,0),storage);
    storage.section.states.put(0,new BlockState("chest"));
    targets.clear(); scanOresInChunk(client,storage,0,0,targets);
    check(targets.get(0).samples.get(0).pos.y()==-64,"incorrect negative world Y");
    Target current=targets.get(0);
    check(validBlockTargets(client,List.of(current,current)).size()==1,"duplicate render entries");
    storage.section.states.put(0,new BlockState("beacon"));
    check(validBlockTargets(client,List.of(current)).isEmpty(),"stale chest rendered after direct palette update");
    storage.section.states.put(0,new BlockState("chest"));
    blockTargets=List.of(current); pendingBlockTargets=new ArrayList<>(blockTargets);
    markWorldDataDirty("unloaded",0,0,client.level);
    check(blockTargets.isEmpty() && pendingBlockTargets.isEmpty(),"unload must remove immediately");
    check(validBlockTargets(client,List.of(current)).isEmpty(),"old chunk generation resurrected");
    targets.clear(); scanOresInChunk(client,storage,0,0,targets); current=targets.get(0);
    blockTargets=List.of(current); pendingBlockTargets=new ArrayList<>(blockTargets);
    markWorldDataDirty("received",0,0,client.level);
    check(blockTargets.isEmpty() && validBlockTargets(client,List.of(current)).isEmpty(),"in-place reload preserved old results");
    targets.clear(); scanOresInChunk(client,storage,0,0,targets); current=targets.get(0);
    client.level.chunks.put(new ChunkKey(0,0),new LevelChunk());
    check(validBlockTargets(client,List.of(current)).isEmpty(),"new chunk object accepted old geometry");
    Object oldWorld=client.level;
    client.level=new Level(); scanLevel=client.level; dirtyChunks.clear();
    markWorldDataDirty("received",0,0,oldWorld);
    check(dirtyChunks.isEmpty(),"old world event affected current world");
    check(validBlockTargets(client,List.of(current)).isEmpty(),"old dimension target accepted");
    ArrayList<Target> many=new ArrayList<>();
    for(int i=500;i>=0;i--) many.add(Target.block(new BlockPos(i,0,0),new BlockState("chest"),1,1,1));
    List<Target> selected=tracerTargets(many,new Vec3(0,0,0));
    check(selected.size()==MAX_TRACERS && many.containsAll(selected),"tracer selection must reuse bounded existing targets");
    for(Target target:selected) check(target.box.maxX<129,"tracer nearest selection incorrect");
    System.out.println("ore variants, colors, stable updates, removals and unloads passed");
  }
}
`;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-scanner-check-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'XrayScannerCheck.java');
  fs.writeFileSync(file, harness);
  const compile = spawnSync('javac', ['-d', directory, file], { encoding: 'utf8' });
  assert.equal(compile.status, 0, compile.stderr);
  const run = spawnSync('java', ['-cp', directory, 'XrayScannerCheck'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /stable updates, removals and unloads passed/u);
});
