'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { readZipEntry } = require('../src/core/zip-entry-reader');

const root = path.join(__dirname, '..');
fs.mkdirSync(path.join(root, 'build'), { recursive: true });
for (const version of ['26.2', '26.3', '26.4']) {
  const jar = path.join(root, 'assets/required-mods', `x-launcher-menu-${version}.jar`);
  const metadata = JSON.parse(readZipEntry(jar, 'fabric.mod.json').toString('utf8'));
  metadata.name = 'X Client Mod';
  delete metadata.description;
  const temporary = fs.mkdtempSync(path.join(root, 'build/x-client-metadata-'));
  fs.writeFileSync(path.join(temporary, 'fabric.mod.json'), JSON.stringify(metadata, null, 2) + '\n');
  execFileSync('jar', ['--update', '--file', jar, '-C', temporary, 'fabric.mod.json'], { windowsHide: true });
  console.log(`Updated X Client Mod metadata for ${version}`);
}
