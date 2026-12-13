'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const root = path.join(__dirname, '..');
const sourceRoot = path.join(root, 'scripts/x-client-java/dev/xlauncher/client');
const readSplitSource = require('./read-split-source');

test('seed preview only uses the exact manual input and has no automatic discovery or commands', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const resolver = fs.readFileSync(path.join(sourceRoot, 'SeedResolver.java'), 'utf8');
  assert.doesNotMatch(resolver, /sendCommand|sendChat|commands\.seed|automatic|getSingleplayerServer|SeedCracker|ClientPacketListener/u);
  const builder = readSplitSource(path.join(root, 'scripts/build-x-launcher-menu-mod.js'));
  assert.doesNotMatch(builder, /xclient\$receiveSeed|SeedCrackerBridge|seedcrackerx:|seedAutoBounds|SeedXraySettings\.automatic/u);
  compileRun({
    'dev/xlauncher/client/SeedResolver.java': resolver,
    'dev/xlauncher/client/SeedXraySettings.java': `package dev.xlauncher.client; final class SeedXraySettings { static String manual="";static String seed(){return manual;} }`,
    'net/minecraft/client/Minecraft.java': `package net.minecraft.client; public class Minecraft { public Object level=new Object(); }`,
    'dev/xlauncher/client/SeedResolverCheck.java': `package dev.xlauncher.client;
import net.minecraft.client.*;
public class SeedResolverCheck {
  static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
  public static void main(String[]args){
    Minecraft c=new Minecraft();
    check(SeedResolver.resolve(c,true).isEmpty()&&SeedResolver.status().equals("Enter seed"),"empty seed was guessed");
    for(String value:new String[]{"6608149111735331168","-9223372036854775808","0","my world"}) {
      SeedXraySettings.manual=value;
      check(SeedResolver.resolve(c,true).equals(value),"manual seed changed or rounded");
    }
    check(SeedResolver.resolve(c,false).isEmpty(),"disabled module returned seed");
    c.level=null;check(SeedResolver.resolve(c,true).isEmpty(),"disconnected seed remains");
  }
}`
  }, 'dev.xlauncher.client.SeedResolverCheck');
});

function compileRun(sources, entrypoint, prepare) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-automatic-check-'));
  try {
    prepare?.(directory);
    const files = Object.entries(sources).map(([name, source]) => { const file = path.join(directory, name); fs.mkdirSync(path.dirname(file), {recursive:true});fs.writeFileSync(file, source);return file; });
    const compile = spawnSync('javac', ['-d', directory, ...files], {encoding:'utf8'});assert.equal(compile.status,0,compile.stderr);
    const run = spawnSync('java', ['-cp', directory, entrypoint], {encoding:'utf8',env:{...process.env,APPDATA:directory}});assert.equal(run.status,0,run.stderr);
  } finally {
    assert.equal(path.dirname(directory), os.tmpdir());assert.ok(path.basename(directory).startsWith('xray-automatic-check-'));
    fs.rmSync(directory,{recursive:true,force:true});
  }
}

test('all 18 ore settings persist independently and migrate old combined ore choices', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const builder = readSplitSource(path.join(root, 'scripts/build-x-launcher-menu-mod.js'));
  const start = builder.indexOf("'dev/xlauncher/client/XraySettings.java': String.raw`") + "'dev/xlauncher/client/XraySettings.java': String.raw`".length;
  const settings = builder.slice(start, builder.indexOf('\n`,',start));
  const worker = fs.readFileSync(path.join(sourceRoot, 'SeedXrayWorker.java'), 'utf8');
  const oreMethod = worker.slice(worker.indexOf('  static int oreType('),worker.lastIndexOf('\n}'));
  compileRun({
    'dev/xlauncher/client/XraySettings.java':settings,
    'dev/xlauncher/client/SeedXraySettings.java':fs.readFileSync(path.join(sourceRoot,'SeedXraySettings.java'),'utf8'),
    'dev/xlauncher/client/OreSettingsCheck.java':`package dev.xlauncher.client;
import java.util.*;import java.nio.file.*;import java.io.*;
public class OreSettingsCheck {
  ${oreMethod}
  static void check(boolean ok,String message){if(!ok)throw new AssertionError(message);}
  public static void main(String[]args)throws Exception{
    check(XraySettings.ORE_IDS.length==18,"missing ore variant");
    check(!XraySettings.ore(5)&&!XraySettings.ore(15),"classic combined diamond setting not migrated");
    check(!SeedXraySettings.ore(5)&&!SeedXraySettings.ore(15),"seed combined diamond setting not migrated");
    for(int i=0;i<18;i++)if(XraySettings.ore(i))XraySettings.toggleOre(i);
    for(int i=0;i<18;i++){
      XraySettings.toggleOre(i);
      for(int j=0;j<18;j++)check(XraySettings.ore(j)==(j==i),"classic variants coupled");
      XraySettings.toggleOre(i);
      boolean[] before=new boolean[18];for(int j=0;j<18;j++)before[j]=SeedXraySettings.ore(j);
      SeedXraySettings.toggleOre(i);
      for(int j=0;j<18;j++)check(SeedXraySettings.ore(j)==(j==i?!before[j]:before[j]),"seed variants coupled");
      SeedXraySettings.toggleOre(i);
      String id=XraySettings.ORE_IDS[i];String block=id.equals("netherite")?"ancient_debris":id.equals("quartz")?"nether_quartz_ore":id+"_ore";
      check(oreType(block)==i,"seed worker collapsed "+block);
    }
    int baseline=XraySettings.scanMask();
    for(int i=0;i<18;i++){
      XraySettings.toggleOre(i);check((XraySettings.scanMask()^baseline)==(1<<i),"scan mask aliases variants");XraySettings.toggleOre(i);
    }
    XraySettings.toggleStorage();XraySettings.toggleSpawners();XraySettings.toggleRedstone();XraySettings.toggleEnderChests();
    check((XraySettings.scanMask()&((1<<18)-1))==0,"ESP flags alias ore variants");
    check((XraySettings.scanMask()&((1|16)<<24))==0,"Grow mask aliases Xray");
    Path dir=Path.of(System.getenv("APPDATA"),".minecraft-launcher");
    Properties persisted=new Properties();try(InputStream input=Files.newInputStream(dir.resolve("x-client-seed-xray.properties"))){persisted.load(input);}
    check(persisted.getProperty("seed").equals("123456789"),"saved manual seed was discarded");
    int revision=SeedXraySettings.seedRevision();
    for(String invalid:List.of("", "  ","9223372036854775808","-9223372036854775809"))
      check(!SeedXraySettings.setSeed(invalid),"invalid seed accepted");
    check(SeedXraySettings.seed().equals("123456789"),"invalid draft overwrote saved seed");
    check(SeedXraySettings.setSeed(" -9223372036854775808 ")&&SeedXraySettings.seed().equals("-9223372036854775808"),"signed manual seed not preserved");
    revision=SeedXraySettings.seedRevision();SeedXraySettings.setSeed("-9223372036854775808");
    check(SeedXraySettings.seedRevision()>revision,"applying same seed cannot retry generation");
    check(SeedXraySettings.setSeed("6608149111735331168")&&SeedXraySettings.seed().equals("6608149111735331168"),"reported server seed was rounded");
    check(SeedXraySettings.setSeed("0")&&SeedXraySettings.seed().equals("0"),"zero manual seed lost");
    check(SeedXraySettings.setSeed("my world")&&SeedXraySettings.seed().equals("my world"),"text manual seed lost");
    try(InputStream input=Files.newInputStream(dir.resolve("x-client-seed-xray.properties"))){persisted.load(input);}
    check(persisted.getProperty("automatic")==null,"legacy automatic mode was retained");
    check(persisted.getProperty("seed").equals("my world"),"manual seed was not persisted");
    for(String id:XraySettings.ORE_IDS)check(persisted.containsKey("ore."+id),"variant not persisted");
  }
}`
  }, 'dev.xlauncher.client.OreSettingsCheck', directory => {
    const config=path.join(directory,'.minecraft-launcher');fs.mkdirSync(config);
    fs.writeFileSync(path.join(config,'x-client-xray.properties'),'ore.diamond=false\n');
    fs.writeFileSync(path.join(config,'x-client-seed-xray.properties'),'seed=123456789\nautomatic=true\nore.diamond=false\n');
  });
});
