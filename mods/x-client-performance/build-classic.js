'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { root, files, classpath, run, argfile } = require('./build');
const mappings = require('./port-mappings');
function build(version) {
  const port = mappings(version);
  if (!port.options || !port.vsync) throw new Error(`VSync mappings incomplete: ${version}`);
  const work = path.join(root, 'build', version);
  const classes = path.join(work, 'classes');
  const resources = path.join(work, 'resources');
  const generated = path.join(work, 'generated/PortableMixin.java');
  fs.mkdirSync(classes, { recursive: true });
  fs.mkdirSync(resources, { recursive: true });
  fs.mkdirSync(path.dirname(generated), { recursive: true });
  fs.writeFileSync(generated, `package dev.xclient.performance.mixin;
import dev.xclient.performance.PortableClient;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
@Mixin(targets = "${port.client.replace(/\//g, '.')}", remap = false)
public abstract class PortableMixin {
 @Inject(method="${port.frame.name}${port.frame.desc}", at=@At("HEAD"))
 private void xp$begin(CallbackInfo ci) { PortableClient.begin(this); }
 @Inject(method="${port.frame.name}${port.frame.desc}", at=@At("RETURN"))
 private void xp$end(CallbackInfo ci) { PortableClient.end(); }
 @Inject(method="${port.tick.name}${port.tick.desc}", at=@At("RETURN"))
 private void xp$tick(CallbackInfo ci) { PortableClient.tick(); }
 ${port.close ? `@Inject(method="${port.close.name}${port.close.desc}", at=@At("HEAD"))
 private void xp$close(CallbackInfo ci) { PortableClient.close(this); }` : ''}
}`);
  const cp = classpath('26.2');
  const sources = [...files(path.join(root, 'src/portable/java')), path.join(root, 'src/main/java/dev/xclient/performance/MonitorGeometry.java'), generated];
  const fingerprint = crypto.createHash('sha256').update(cp.join('\n'));
  for (const source of sources) fingerprint.update(fs.readFileSync(source));
  const cached = path.join(root, 'build/portable-classes', fingerprint.digest('hex'));
  if (!fs.existsSync(path.join(cached, 'complete.json'))) {
    fs.mkdirSync(cached, { recursive: true });
    run('javac', [argfile(path.join(work, 'compile.args'), ['--release', '8', '-Xlint:-options', '-proc:none', '-encoding', 'UTF-8', '-cp', cp.join(path.delimiter), '-d', cached, ...sources])]);
    fs.writeFileSync(path.join(cached, 'complete.json'), '{}');
  }
  fs.cpSync(path.join(cached, 'dev'), path.join(classes, 'dev'), { recursive: true });
  const runtimeMember = member => member ? { name: member.name } : null;
  fs.writeFileSync(path.join(resources, 'x-client-performance.port.json'), JSON.stringify({
    version, options: runtimeMember(port.options), vsync: runtimeMember(port.vsync), optionValue: runtimeMember(port.optionValue)
  }, null, 2));
  fs.writeFileSync(path.join(resources, 'fabric.mod.json'), JSON.stringify({ schemaVersion: 1,
    id: 'x-client-performance', version: '1.1.0', name: 'X-Client Performance', environment: 'client', license: 'MIT',
    description: 'Frame telemetry and optional native monitor synchronization; synchronization is off by default.',
    entrypoints: { client: ['dev.xclient.performance.PortableClient'] }, mixins: ['x-client-performance.mixins.json'],
    depends: { fabricloader: '>=0.15.0', minecraft: version, java: `>=${port.clientInput.java}` }
  }, null, 2));
  fs.writeFileSync(path.join(resources, 'x-client-performance.mixins.json'), JSON.stringify({ required: true,
    minVersion: '0.8', package: 'dev.xclient.performance.mixin', compatibilityLevel: 'JAVA_8',
    client: ['PortableMixin'], injectors: { defaultRequire: 1 } }, null, 2));
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(resources, 'LICENSE'));
  const output = path.join(root, 'dist', `x-client-performance-1.1.0-mc${version}.jar`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  run('jar', ['--create', '--file', output, '-C', classes, 'dev', '-C', resources, '.']);
  console.log(`Built ${version} (native-sync, Java ${port.clientInput.java}+, bytecode Java 8)`);
  return { version, cp, classes, output, work, port };
}
module.exports = { build };
