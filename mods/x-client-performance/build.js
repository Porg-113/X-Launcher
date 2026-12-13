'use strict';

// Standalone build against the user's installed, unobfuscated Minecraft jars.
// No generated API stubs and no changes to the launcher or X-Client mod.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = __dirname;
const minecraft = process.env.MINECRAFT_HOME || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), '.minecraft');
const catalogPath = path.join(root, 'ports.json');
const supported = fs.existsSync(catalogPath)
  ? JSON.parse(fs.readFileSync(catalogPath, 'utf8')).ports.filter(port => port.availableFromLoader).map(port => port.minecraft)
  : ['26.2', '26.3', '26.4'];
const modern = supported.filter(version => version.startsWith('26.'));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
  return result;
}
function files(directory, suffix = '.java') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? files(path.join(directory, entry.name), suffix)
    : entry.name.endsWith(suffix) ? [path.join(directory, entry.name)] : []);
}
function latestLibrary(group, artifact) {
  const directory = path.join(minecraft, 'libraries', ...group.split('.'), artifact);
  const names = fs.readdirSync(directory).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const jars = names.map(name => path.join(directory, name, `${artifact}-${name}.jar`)).filter(file => fs.existsSync(file));
  if (!jars.length) throw new Error(`Missing installed dependency ${group}:${artifact}`);
  return jars.at(-1);
}
function classpath(version, nativeJars = false) {
  const localMetadata = path.join(minecraft, 'versions', version, `${version}.json`);
  const work = path.join(root, 'build/ports', version);
  const metadata = JSON.parse(fs.readFileSync(fs.existsSync(localMetadata) ? localMetadata : path.join(work, 'minecraft.json'), 'utf8'));
  const platform = { win32: 'windows', darwin: 'osx', linux: 'linux' }[process.platform];
  const jars = metadata.libraries.filter(library => {
    if (!library.rules?.length) return true;
    let allowed = false;
    for (const rule of library.rules) if (!rule.os || !rule.os.name || rule.os.name === platform) allowed = rule.action === 'allow';
    return allowed;
  }).filter(library => !library.name?.includes(':natives-')
    || (nativeJars && /:natives-windows$/.test(library.name)))
    .map(library => library.downloads?.artifact?.path)
    .filter(Boolean).map(file => fs.existsSync(path.join(minecraft, 'libraries', file))
      ? path.join(minecraft, 'libraries', file) : path.join(work, 'libraries', file));
  const localClient = path.join(minecraft, 'versions', version, `${version}.jar`);
  const required = [fs.existsSync(localClient) ? localClient : path.join(work, 'client.jar'),
    latestLibrary('net.fabricmc', 'fabric-loader'), latestLibrary('net.fabricmc', 'sponge-mixin')];
  for (const file of [...required, ...jars]) if (!fs.existsSync(file)) throw new Error(`Missing installed dependency: ${file}`);
  // Fabric's Mixin implementation needs ASM at runtime. Resolve the actual installed libraries.
  for (const artifact of ['asm', 'asm-tree', 'asm-commons', 'asm-analysis', 'asm-util']) required.push(latestLibrary('org.ow2.asm', artifact));
  if (nativeJars && fs.existsSync(path.join(work, 'runtime.json')))
    required.push(...JSON.parse(fs.readFileSync(path.join(work, 'runtime.json'), 'utf8')).nativeJars);
  if (!version.startsWith('26.') && fs.existsSync(path.join(work, 'intermediary.jar'))) required.push(path.join(work, 'intermediary.jar'));
  return [...new Set([...required, ...jars])];
}
function argfile(file, args) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, args.map(value => `"${String(value).replace(/\\/g, '/').replace(/"/g, '\\"')}"`).join('\n'));
  return `@${file}`;
}
function build(version) {
  if (!supported.includes(version)) throw new Error(`Unsupported Minecraft version: ${version}`);
  if (!modern.includes(version)) return require('./build-classic').build(version);
  const work = path.join(root, 'build', version);
  const classes = path.join(work, 'classes');
  const resources = path.join(work, 'resources');
  fs.mkdirSync(classes, { recursive: true });
  fs.mkdirSync(resources, { recursive: true });
  const cp = classpath(version);
  const isEarly26 = version.startsWith('26.1');
  const sources = [...files(path.join(root, 'src/main/java')).filter(file => !isEarly26 || path.basename(file) !== 'GameAccess.java'),
    ...files(path.join(root, `src/${['26.3', '26.4'].includes(version) ? '26.3' : '26.2'}/java`)).filter(file => !isEarly26 || !['PresentMixin.java', 'NativeSwapMixin.java'].includes(path.basename(file))),
    ...(isEarly26 ? files(path.join(root, 'src/26.1/java')) : [])];
  run('javac', [argfile(path.join(work, 'compile.args'), ['--release', '21', '-proc:none', '-encoding', 'UTF-8', '-cp', cp.join(path.delimiter), '-d', classes, ...sources])]);
  fs.writeFileSync(path.join(resources, 'fabric.mod.json'), JSON.stringify({
    schemaVersion: 1, id: 'x-client-performance', version: '1.1.0', name: 'X-Client Performance',
    description: 'Caches static dropped-item model bounds. Uncapped rendering by default, optional monitor synchronization and frame telemetry.',
    authors: ['X-Client'], license: 'MIT', environment: 'client',
    entrypoints: { client: ['dev.xclient.performance.PerformanceClient'] },
    mixins: ['x-client-performance.mixins.json'],
    depends: { fabricloader: '>=0.19.0', minecraft: version, java: '>=25' }
  }, null, 2));
  fs.writeFileSync(path.join(resources, 'x-client-performance.mixins.json'), JSON.stringify({
    required: true, minVersion: '0.8.7', package: 'dev.xclient.performance.mixin', compatibilityLevel: 'JAVA_21',
    client: ['MinecraftMixin', 'PresentMixin', 'NativeSwapMixin', 'ItemLayerAccess', 'ItemModelBoundsMixin', 'ItemStackBoundsMixin'], injectors: { defaultRequire: 1 },
    mixinPriority: 900
  }, null, 2));
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(resources, 'LICENSE'));
  const output = path.join(root, 'dist', `x-client-performance-1.1.0-mc${version}.jar`);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  // Package only our namespace; dependencies and compiler argfiles cannot leak into the JAR.
  run('jar', ['--create', '--file', output, '-C', classes, 'dev', '-C', resources, '.']);
  console.log(`Built ${output}`);
  return { version, cp, classes, output, work };
}
module.exports = { root, minecraft, supported, modern, files, classpath, run, argfile, build };
if (require.main === module) for (const version of process.argv.slice(2).length ? process.argv.slice(2) : supported) build(version);
