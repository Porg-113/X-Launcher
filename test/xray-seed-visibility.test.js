'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

test('seed predictions reject confirmed air and fluid positions while preserving hidden stone', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const source = fs.readFileSync(path.join(__dirname, '..', 'scripts/x-client-java/dev/xlauncher/client/SeedXrayController.java'), 'utf8');
  const start = source.indexOf('  private static boolean canStillContainOre(');
  assert.ok(start >= 0);
  const method = source.slice(start, source.indexOf('\n  }', start) + 4);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-seed-visibility-'));
  try {
    const java = `public class SeedVisibilityCheck {
      record Fluid(boolean empty) { boolean isEmpty(){return empty;} }
      record BlockState(boolean air,boolean fluid) { boolean isAir(){return air;} Fluid getFluidState(){return new Fluid(!fluid);} }
      ${method}
      public static void main(String[] args) {
        if(canStillContainOre(new BlockState(true,false)))throw new AssertionError("mined block still shown");
        if(canStillContainOre(new BlockState(false,true)))throw new AssertionError("fluid still shown as ore");
        if(!canStillContainOre(new BlockState(false,false)))throw new AssertionError("hidden stone incorrectly disproves a seed prediction");
      }
    }`;
    const file = path.join(directory, 'SeedVisibilityCheck.java');fs.writeFileSync(file, java);
    const compile = spawnSync('javac', ['-d',directory,file], {encoding:'utf8'});assert.equal(compile.status,0,compile.stderr);
    const run = spawnSync('java',['-cp',directory,'SeedVisibilityCheck'],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);
  } finally {
    assert.equal(path.dirname(directory),os.tmpdir());assert.ok(path.basename(directory).startsWith('xray-seed-visibility-'));
    fs.rmSync(directory,{recursive:true,force:true});
  }
});
