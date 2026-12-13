#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '..');
const BUILD_DIR = path.join(PROJECT_ROOT, 'build', 'x-instant-break-server');
const OUTPUT_DIR = path.join(PROJECT_ROOT, 'assets', 'required-mods');
const MOD_VERSION = '1.0.0';
const SUPPORTED_MINECRAFT_VERSIONS = ['26.1', '26.1.1', '26.1.2'];

function ensureDir(targetPath) {
  fs.mkdirSync(targetPath, { recursive: true });
}

function removeDir(targetPath) {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function writeFile(filePath, content) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content.replace(/\r?\n/g, '\n'), 'utf8');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || PROJECT_ROOT,
    stdio: 'inherit',
    shell: false
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} failed with exit code ${result.status}`);
  }
}

function collectFiles(dir, extension) {
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...collectFiles(fullPath, extension));
    } else if (entry.isFile() && entry.name.endsWith(extension)) {
      result.push(fullPath);
    }
  }
  return result;
}

function writeArgFile(filePath, args) {
  const lines = args.map((arg) => `"${String(arg).replace(/\\/g, '/')}"`);
  writeFile(filePath, `${lines.join('\n')}\n`);
  return filePath;
}

function compileJavaFromSourceDirs(sourceDirs, classDir) {
  ensureDir(classDir);
  const sources = sourceDirs.flatMap((sourceDir) => collectFiles(sourceDir, '.java'));
  const argFile = writeArgFile(path.join(classDir, 'sources.args'), sources);
  run('javac', [
    '--release',
    '21',
    '-encoding',
    'UTF-8',
    '-d',
    classDir,
    `@${argFile}`
  ]);
}

function packageJar(outputPath, classDir, resourcesDir) {
  ensureDir(path.dirname(outputPath));
  const args = ['--create', '--file', outputPath, '-C', classDir, '.'];
  if (fs.existsSync(resourcesDir)) {
    args.push('-C', resourcesDir, '.');
  }
  run('jar', args);
}

function writeSources(rootDir, sources) {
  for (const [relativePath, content] of Object.entries(sources)) {
    writeFile(path.join(rootDir, relativePath), content.trimStart());
  }
}

function manifestFor(dependsMinecraft) {
  return `${JSON.stringify({
    schemaVersion: 1,
    id: 'x-instant-break-server',
    version: MOD_VERSION,
    name: 'X Instant Break Server',
    description: 'Server-side companion for X Launcher instant block breaking on private Fabric servers.',
    authors: ['X Launcher'],
    environment: 'server',
    mixins: [
      'x-instant-break-server.mixins.json'
    ],
    depends: {
      fabricloader: '>=0.18.0',
      minecraft: dependsMinecraft,
      java: '>=21'
    }
  }, null, 2)}\n`;
}

function writeResources(resourcesDir, dependsMinecraft) {
  writeFile(path.join(resourcesDir, 'fabric.mod.json'), manifestFor(dependsMinecraft));
  writeFile(path.join(resourcesDir, 'x-instant-break-server.mixins.json'), `${JSON.stringify({
    required: false,
    package: 'dev.xlauncher.instantbreak.mixin',
    compatibilityLevel: 'JAVA_21',
    mixins: [
      'ServerPlayerGameModeMixin'
    ],
    injectors: {
      defaultRequire: 0
    }
  }, null, 2)}\n`);
}

const mixinStubs = {
  'org/spongepowered/asm/mixin/Mixin.java': `
package org.spongepowered.asm.mixin;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
public @interface Mixin {
  Class<?>[] value() default {};
}
`,
  'org/spongepowered/asm/mixin/injection/At.java': `
package org.spongepowered.asm.mixin.injection;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.RUNTIME)
@Target({})
public @interface At {
  String value();
}
`,
  'org/spongepowered/asm/mixin/injection/Inject.java': `
package org.spongepowered.asm.mixin.injection;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.METHOD)
public @interface Inject {
  String method();
  At at();
  boolean cancellable() default false;
  int require() default -1;
}
`,
  'org/spongepowered/asm/mixin/injection/callback/CallbackInfo.java': `
package org.spongepowered.asm.mixin.injection.callback;

public class CallbackInfo {
  public void cancel() {
  }
}
`
};

const officialStubs = {
  ...mixinStubs,
  'net/minecraft/core/BlockPos.java': `
package net.minecraft.core;

public class BlockPos {
}
`,
  'net/minecraft/core/Direction.java': `
package net.minecraft.core;

public enum Direction {
  DOWN, UP, NORTH, SOUTH, WEST, EAST
}
`,
  'net/minecraft/network/protocol/game/ServerboundPlayerActionPacket.java': `
package net.minecraft.network.protocol.game;

public class ServerboundPlayerActionPacket {
  public enum Action {
    START_DESTROY_BLOCK,
    ABORT_DESTROY_BLOCK,
    STOP_DESTROY_BLOCK
  }
}
`,
  'net/minecraft/server/level/ServerPlayerGameMode.java': `
package net.minecraft.server.level;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.protocol.game.ServerboundPlayerActionPacket;

public class ServerPlayerGameMode {
  public void handleBlockBreakAction(BlockPos pos, ServerboundPlayerActionPacket.Action action, Direction direction, int maxBuildHeight, int sequence) {
  }

  public boolean destroyBlock(BlockPos pos) {
    return false;
  }
}
`
};

const officialSources = {
  'dev/xlauncher/instantbreak/mixin/ServerPlayerGameModeMixin.java': `
package dev.xlauncher.instantbreak.mixin;

import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.protocol.game.ServerboundPlayerActionPacket;
import net.minecraft.server.level.ServerPlayerGameMode;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ServerPlayerGameMode.class)
public abstract class ServerPlayerGameModeMixin {
  @Inject(method = "handleBlockBreakAction", at = @At("HEAD"), cancellable = true, require = 0)
  private void xclient$instantBreak(BlockPos pos, ServerboundPlayerActionPacket.Action action, Direction direction,
      int maxBuildHeight, int sequence, CallbackInfo callback) {
    if (action == ServerboundPlayerActionPacket.Action.START_DESTROY_BLOCK && pos != null) {
      ((ServerPlayerGameMode) (Object) this).destroyBlock(pos);
      callback.cancel();
    }
  }
}
`
};

function buildOfficial(minecraftVersion) {
  const workDir = path.join(BUILD_DIR, `official-${minecraftVersion}`);
  const sourceDir = path.join(workDir, 'src');
  const stubSourceDir = path.join(workDir, 'stubs');
  const classDir = path.join(workDir, 'classes');
  const resourcesDir = path.join(workDir, 'resources');
  const outputPath = path.join(OUTPUT_DIR, `x-instant-break-server-${minecraftVersion}.jar`);
  removeDir(workDir);
  writeSources(sourceDir, officialSources);
  writeSources(stubSourceDir, officialStubs);
  writeResources(resourcesDir, minecraftVersion);
  compileJavaFromSourceDirs([sourceDir, stubSourceDir], classDir);
  removeDir(path.join(classDir, 'net'));
  removeDir(path.join(classDir, 'org'));
  fs.rmSync(path.join(classDir, 'sources.args'), { force: true });
  packageJar(outputPath, classDir, resourcesDir);
  return outputPath;
}

function main() {
  removeDir(BUILD_DIR);
  ensureDir(OUTPUT_DIR);
  const outputs = SUPPORTED_MINECRAFT_VERSIONS.map(buildOfficial);
  console.log('Built X Instant Break server companion jars:');
  for (const outputPath of outputs) {
    console.log(`- ${outputPath}`);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
