'use strict';

// Download compatibility fixtures only into this project's ignored build directory.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { root, supported } = require('./build');
const projects = { 'fabric-api': 'P7dR8mSH', sodium: 'AANobbMI', iris: 'YL57xq9U', voxy: 'fxxUqruK' };
async function json(route) {
  const result = await fetch(`https://api.modrinth.com/v2/${route}`, { headers: { 'User-Agent': 'X-Client-Performance/1.1.0 compatibility-test' }, signal: AbortSignal.timeout(30000) });
  if (!result.ok) throw new Error(`${route}: HTTP ${result.status}`);
  return result.json();
}
(async () => {
  for (const minecraft of process.argv.slice(2).length ? process.argv.slice(2) : supported) {
    if (!supported.includes(minecraft)) throw new Error(`Unsupported ${minecraft}`);
    const directory = path.join(root, 'build', 'compat-mods', minecraft);
    fs.mkdirSync(directory, { recursive: true });
    const versions = new Map();
    for (const [name, projectId] of Object.entries(projects)) {
      const list = await json(`project/${projectId}/version?loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent(JSON.stringify([minecraft]))}`);
      const candidates = list.filter(version => version.game_versions.includes(minecraft) && version.loaders.includes('fabric'));
      const selected = candidates.find(version => version.version_type === 'release') || candidates[0];
      if (!selected) throw new Error(`No ${name} build for ${minecraft}`);
      versions.set(projectId, selected);
    }
    // Respect required pinned Modrinth versions before selecting unpinned transitive projects.
    const processed = new Set();
    for (const selected of versions.values()) {
      for (const dep of selected.dependencies || []) {
        if (dep.dependency_type !== 'required') continue;
        if (dep.version_id && !processed.has(dep.version_id)) {
          processed.add(dep.version_id);
          const pinned = await json(`version/${dep.version_id}`);
          if (!pinned.game_versions.includes(minecraft)) throw new Error(`Dependency ${pinned.id} targets another game version`);
          versions.set(pinned.project_id, pinned);
        } else if (dep.project_id && !versions.has(dep.project_id)) {
          const candidates = await json(`project/${dep.project_id}/version?loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent(JSON.stringify([minecraft]))}`);
          if (!candidates.length) throw new Error(`Missing dependency ${dep.project_id}`);
          versions.set(dep.project_id, candidates.find(version => version.version_type === 'release') || candidates[0]);
        }
      }
    }
    const manifest = [];
    for (const [projectId, version] of versions) {
      const file = version.files.find(file => file.primary) || version.files[0];
      if (!file || !file.hashes?.sha1 || path.basename(file.filename) !== file.filename || !file.filename.endsWith('.jar')) throw new Error('Invalid mod download metadata');
      const response = await fetch(file.url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`Download failed: ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (crypto.createHash('sha1').update(bytes).digest('hex') !== file.hashes.sha1) throw new Error('Invalid downloaded hash');
      fs.writeFileSync(path.join(directory, file.filename), bytes);
      manifest.push({ projectId, version: version.version_number, versionId: version.id, filename: file.filename, sha1: file.hashes.sha1, url: file.url });
    }
    fs.writeFileSync(path.join(directory, 'fixtures.json'), JSON.stringify(manifest, null, 2));
    console.log(`Prepared ${minecraft}: ${manifest.map(mod => `${mod.filename}`).join(', ')}`);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
