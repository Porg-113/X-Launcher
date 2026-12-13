const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  assertTrustedHttpsUrl,
  createRobustness,
  hashFile,
  hasZipEndOfCentralDirectory,
  verifyFileIntegrity
} = require('../src/core/robustness');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'x-launcher-robustness-'));
}

test('readJsonFile restores corrupt state from a valid backup', () => {
  const tempDir = createTempDir();
  try {
    const robustness = createRobustness({ configDir: tempDir });
    const stateFile = path.join(tempDir, 'state.json');

    robustness.writeJsonFileAtomic(stateFile, { version: 2, mods: ['fabric-api'] }, {
      label: 'state',
      backup: false
    });
    robustness.createFileBackup(stateFile, 'known-good');
    fs.writeFileSync(stateFile, '{not-json', 'utf8');

    const restored = robustness.readJsonFile(stateFile, { version: 0 }, {
      label: 'state',
      normalize: (value) => value
    });

    assert.equal(restored.version, 2);
    assert.deepEqual(restored.mods, ['fabric-api']);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).version, 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('writeJsonFileAtomic creates backups before critical writes', () => {
  const tempDir = createTempDir();
  try {
    const robustness = createRobustness({ configDir: tempDir });
    const stateFile = path.join(tempDir, 'launcher-config.json');

    robustness.writeJsonFileAtomic(stateFile, { selectedVersionId: 'old' }, {
      label: 'launcher-config',
      backup: false
    });
    robustness.writeJsonFileAtomic(stateFile, { selectedVersionId: 'new' }, {
      label: 'launcher-config'
    });

    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).selectedVersionId, 'new');
    const backups = robustness.listBackupsForFile(stateFile);
    assert.equal(backups.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(backups[0], 'utf8')).selectedVersionId, 'old');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('trusted URL validation rejects non-HTTPS and unknown hosts', () => {
  assert.doesNotThrow(() => assertTrustedHttpsUrl('https://api.modrinth.com/v2/search', ['api.modrinth.com']));
  assert.throws(() => assertTrustedHttpsUrl('http://api.modrinth.com/v2/search', ['api.modrinth.com']), /Unsafe download URL protocol/u);
  assert.throws(() => assertTrustedHttpsUrl('https://example.com/mod.jar', ['cdn.modrinth.com']), /Untrusted download host/u);
});

test('hashFile returns deterministic file hashes', () => {
  const tempDir = createTempDir();
  try {
    const filePath = path.join(tempDir, 'file.txt');
    fs.writeFileSync(filePath, 'launcher', 'utf8');
    assert.equal(hashFile(filePath), '5b4cc0d40c32fe7bda168d366f41572d32a5ec69');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('verifyFileIntegrity checks hashes and file size', () => {
  const tempDir = createTempDir();
  try {
    const filePath = path.join(tempDir, 'file.bin');
    fs.writeFileSync(filePath, 'launcher', 'utf8');

    assert.equal(verifyFileIntegrity(filePath, {
      expectedSha1: '5b4cc0d40c32fe7bda168d366f41572d32a5ec69',
      expectedSha512: '4d3325328b1597b7090ef895419a191670756cc2590704a4ba2712f088d9a2d6271a7a45c6211a3dab942d675c387fffc5a4e6ba27784afd0f82b57778836538',
      expectedSize: 8
    }).ok, true);

    const failed = verifyFileIntegrity(filePath, {
      expectedSha1: '0000000000000000000000000000000000000000',
      expectedSize: 9
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.issues.some((issue) => issue.includes('SHA1 stimmt nicht')), true);
    assert.equal(failed.issues.some((issue) => issue.includes('Dateigröße stimmt nicht')), true);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('verifyFileIntegrity detects corrupt ZIP or JAR containers', () => {
  const tempDir = createTempDir();
  try {
    const validZipPath = path.join(tempDir, 'empty.zip');
    const corruptZipPath = path.join(tempDir, 'corrupt.zip');
    fs.writeFileSync(validZipPath, Buffer.from([
      0x50, 0x4b, 0x05, 0x06,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      0x00, 0x00
    ]));
    fs.writeFileSync(corruptZipPath, 'not-a-zip', 'utf8');

    assert.equal(hasZipEndOfCentralDirectory(validZipPath), true);
    assert.equal(verifyFileIntegrity(validZipPath, { requireZipEndRecord: true }).ok, true);
    assert.equal(hasZipEndOfCentralDirectory(corruptZipPath), false);
    assert.equal(verifyFileIntegrity(corruptZipPath, { requireZipEndRecord: true }).ok, false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
