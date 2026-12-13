'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { root, run } = require('./build');
const version = require('./package.json').version;
const catalogPath = path.join(root, 'ports.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const stage = fs.mkdtempSync(path.join(root, 'build/release-'));
const sums = [], zipSums = [];
for (const port of catalog.ports) {
  const filename = `x-client-performance-${version}-mc${port.minecraft}.jar`;
  const source = path.join(root, 'dist', filename);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
  const proofFile = path.join(root, 'build/proofs', `${hash}.json`);
  const proof = fs.existsSync(proofFile) ? JSON.parse(fs.readFileSync(proofFile, 'utf8')) : {};
  if (!proof.bytecode || proof.version !== port.minecraft || proof.sha256 !== hash)
    throw new Error(`No bytecode validation for these exact artifact bytes: ${filename}`);
  port.status = proof.runtime ? (proof.scope === 'world' ? 'world-tested' : 'smoke-tested') : 'bytecode-validated';
  port.backend = port.minecraft.startsWith('26.') ? 'item-cache-and-decoupled-present' : 'optional-native-sync';
  port.artifact = filename;
  port.sha256 = hash;
  sums.push(`${hash}  ${filename}`);
  zipSums.push(`${hash}  versions/${port.minecraft}/${filename}`);
  const destination = path.join(stage, 'versions', port.minecraft);
  fs.mkdirSync(destination, { recursive: true });
  fs.copyFileSync(source, path.join(destination, filename));
}
catalog.modVersion = version;
catalog.validatedAt = new Date().toISOString();
fs.writeFileSync(catalogPath, JSON.stringify(catalog, null, 2) + '\n');
const intro = `# X-Client Performance ${version}: Fabric 1.14 bis ${catalog.latestRelease}\n\n${catalog.ports.length} versionsgenaue JARs. Nur reguläre Java-Releases, keine Snapshots, kein Forge oder Legacy Fabric.\n\n`;
const explanation = 'Alle ausgelieferten JARs wurden anhand ihrer exakten SHA-256-Prüfsumme gegen die tatsächlich geprüften Dateien verifiziert. Build/Bytecode ist kein Laufzeittest. Starttest bedeutet echter Fabric-Client am Titelbildschirm; Welttest bedeutet zusätzlich geladene Testwelt mit Items und Mobs. Physische Monitorwechsel und aktive Shader-Pakete sind damit nicht allgemein bewiesen.\n\n26.x enthalten den Item-Bounds-Cache und entkoppelte OpenGL-Bildausgabe. 1.14–1.21.11 enthalten weiterhin den Kompatibilitätspfad, dessen natives VSync nun optional und standardmäßig aus ist. Diese Ports erhalten dadurch keinen nachgewiesenen neuen FPS-Gewinn. Standardmäßig gibt es keine eigene Begrenzung vollständig gerenderter Frames. Details und Messgrenzen: README.md und VALIDATION.md.\n\nGenau eine passende JAR installieren. Niemals alle Versionen gemeinsam verwenden.\n\n';
function table(prefix) {
  const labels = { 'world-tested': 'Build + Bytecode + Welt', 'smoke-tested': 'Build + Bytecode + Start', 'bytecode-validated': 'Build + Bytecode' };
  return '| Minecraft | Backend | Prüfung dieser Datei | JAR |\n| --- | --- | --- | --- |\n' + catalog.ports.map(port =>
    `| ${port.minecraft} | ${port.backend} | ${labels[port.status]} | [${port.artifact}](${prefix === 'dist' ? 'dist/' : 'versions/' + port.minecraft + '/'}${port.artifact}) |`).join('\n') + '\n';
}
fs.writeFileSync(path.join(root, 'VERSIONS.md'), intro + explanation + table('dist'));
fs.writeFileSync(path.join(stage, 'VERSIONS.md'), intro + explanation + table('versions'));
for (const name of ['README.md', 'VALIDATION.md', 'LICENSE']) fs.copyFileSync(path.join(root, name), path.join(stage, name));
fs.writeFileSync(path.join(root, 'dist/SHA256SUMS.txt'), sums.join('\n') + '\n');
fs.writeFileSync(path.join(stage, 'SHA256SUMS.txt'), zipSums.join('\n') + '\n');
fs.copyFileSync(catalogPath, path.join(stage, 'ports.json'));
const output = path.join(root, 'dist', `x-client-performance-fabric-1.14-to-${catalog.latestRelease}.zip`);
run('jar', ['--create', '--no-manifest', '--file', output, '-C', stage, '.']);
console.log(`Packaged ${catalog.ports.length} verified JARs; runtime tests: ${catalog.ports.filter(port => port.status !== 'bytecode-validated').map(port => port.minecraft + ' (' + port.status + ')').join(', ')}`);
console.log(output);
