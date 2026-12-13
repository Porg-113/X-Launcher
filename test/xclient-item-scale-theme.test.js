'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');

test('item size persists, stays positive across its range, and launcher colors refresh live', t => {
  if (spawnSync('javac', ['-version']).status !== 0) return t.skip('JDK unavailable');
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'xclient-visual-settings-'));
  try {
    const builder = readSplitSource(path.join(root, 'scripts/build-x-launcher-menu-mod.js'));
    assert.match(builder, /new Module\("itemscale", "Item Scale",[^\n]*false, false\)/);
    const marker = "'dev/xlauncher/client/LauncherTheme.java': String.raw`";
    const start = builder.indexOf(marker) + marker.length;
    fs.writeFileSync(path.join(directory, 'LauncherTheme.java'), builder.slice(start, builder.indexOf('\n`,', start)));
    fs.copyFileSync(path.join(root, 'scripts/x-client-java/dev/xlauncher/client/ItemScaleSettings.java'), path.join(directory, 'ItemScaleSettings.java'));
    fs.writeFileSync(path.join(directory, 'SettingsCheck.java'), `package dev.xlauncher.client;
import java.nio.file.*;
public class SettingsCheck {
  static void check(boolean ok, String message) { if (!ok) throw new AssertionError(message); }
  public static void main(String[] args) throws Exception {
    if (args.length > 0) {
      check(ItemScaleSettings.value() == 3, "item scale not persisted across sessions");
      return;
    }
    check(ItemScaleSettings.value() == 0 && ItemScaleSettings.factor() == 1, "default changed vanilla size");
    ItemScaleSettings.setValue(-999);
    check(ItemScaleSettings.value() == -10, "minimum not clamped");
    float previous = 0;
    for (int i = -10; i <= 5; i++) {
      ItemScaleSettings.setValue(i);
      float scale = ItemScaleSettings.factor();
      check(Float.isFinite(scale) && scale > previous, "slider inverted, hid or failed to enlarge items");
      previous = scale;
    }
    ItemScaleSettings.setValue(999);
    check(ItemScaleSettings.value() == 5, "maximum not clamped");
    ItemScaleSettings.setValue(3);
    Path theme = Path.of(System.getenv("APPDATA"), ".minecraft-launcher", "x-launcher-theme.json");
    Files.writeString(theme, "{\\"primaryColor\\":\\"#ff2200\\"}");
    check(LauncherTheme.accent() == 0xff2200, "initial launcher color missing");
    Thread.sleep(140);
    Files.writeString(theme, "{\\"primaryColor\\":\\"#00ffaa\\"}");
    check(LauncherTheme.accent() == 0x00ffaa, "launcher color failed to update in the same session");
  }
}`);
    const compile = spawnSync('javac', ['-d', directory, ...['LauncherTheme.java', 'ItemScaleSettings.java', 'SettingsCheck.java'].map(name => path.join(directory, name))], {encoding:'utf8', windowsHide:true});
    assert.equal(compile.status, 0, compile.stderr);
    for (const args of [[], ['reload']]) {
      const run = spawnSync('java', ['-cp', directory, 'dev.xlauncher.client.SettingsCheck', ...args], {encoding:'utf8', windowsHide:true, env:{...process.env, APPDATA:directory}});
      assert.equal(run.status, 0, run.stderr);
    }
  } finally {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('xclient-visual-settings-'));
    fs.rmSync(directory, {recursive:true, force:true});
  }
});
