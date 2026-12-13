'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { sha512 } = require('../src/core/windows-security');

async function buildPrelaunchPayload(directory, version) {
  if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error('Prelaunch releases require a stable numeric version.');
  const app = path.join(directory, 'win-unpacked');
  const { extractFile } = require('@electron/asar');
  const packaged = JSON.parse(extractFile(path.join(app, 'resources', 'app.asar'), 'package.json').toString());
  if (packaged.version !== version) throw new Error('Packaged application version differs from release version.');
  if (!fs.existsSync(path.join(app, 'X Launcher App.exe'))) throw new Error('Packaged Electron executable missing.');
  const archive = path.resolve(directory, `X-${version}-app.zip`);
  const zip = new (require('yazl').ZipFile)();
  const output = fs.createWriteStream(`${archive}.tmp`);
  const written = pipeline(zip.outputStream, output);
  function addDirectory(relative = '') {
    for (const entry of fs.readdirSync(path.join(app, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!relative && ['.x-prelaunch', 'prelaunch-version.json'].includes(entry.name)) continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Symlink in release payload: ${name}`);
      if (entry.isDirectory()) addDirectory(name);
      else if (entry.isFile()) zip.addFile(path.join(app, name), name, { compressionLevel: 6 });
      else throw new Error(`Unsupported release payload entry: ${name}`);
    }
  }
  try {
    addDirectory();
    zip.addBuffer(Buffer.from(JSON.stringify({ version })), 'prelaunch-version.json');
    zip.end();
    await written;
    fs.renameSync(`${archive}.tmp`, archive);
  } catch (error) {
    output.destroy(error);
    await written.catch(() => {});
    fs.rmSync(`${archive}.tmp`, { force: true });
    throw error;
  }
  const manifest = { schema: 1, version, size: fs.statSync(archive).size, sha512: await sha512(archive) };
  const file = path.join(directory, 'prelaunch.json');
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  fs.renameSync(`${file}.tmp`, file);
  return { archive, manifest: file };
}
module.exports = { buildPrelaunchPayload };
