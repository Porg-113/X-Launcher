'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const projectRoot = path.join(__dirname, '..');
const mainSource = readSplitSource(path.join(projectRoot, 'src', 'main.js'));
const rendererSource = readSplitSource(path.join(projectRoot, 'app.js'));

test('the central operation store drives install, removal, IPC and renderer state', () => {
  assert.match(mainSource, /createContentOperationStore/u);
  assert.match(mainSource, /CONTENT_OPERATIONS\.install/u);
  assert.match(mainSource, /CONTENT_OPERATIONS\.remove/u);
  assert.match(mainSource, /get-content-operation-statuses/u);
  assert.match(rendererSource, /onContentOperationStatus/u);
  assert.match(rendererSource, /state === 'verifying'/u);
  assert.match(rendererSource, /operationStatus\?\.error/u);
});

test('download completion verifies a temporary file and swaps it without deleting the live target first', () => {
  const start = mainSource.indexOf('async function downloadFileOnce(');
  const end = mainSource.indexOf('\nfunction isRetryableDownloadError', start);
  const method = mainSource.slice(start, end);
  assert.match(method, /verifyFileIntegrity\(tempPath/u);
  assert.match(method, /fs\.promises\.rename\(destinationPath, replacementPath\)/u);
  assert.match(method, /fs\.promises\.rename\(tempPath, destinationPath\)/u);
  assert.doesNotMatch(method, /fs\.unlinkSync\(destinationPath\)/u);
});

test('resource-pack inventory is asynchronous, cached and normalizes one wrapper directory', () => {
  assert.match(mainSource, /async function listDownloadablePackFilesRecursive/u);
  assert.match(mainSource, /LOCAL_PACK_ICON_CACHE/u);
  assert.match(mainSource, /async function normalizeWrappedResourcePackArchive/u);
  assert.match(mainSource, /parseResourcePackMetadata/u);
  assert.match(mainSource, /structureNormalized/u);
  assert.match(mainSource, /modContext\.resourcepacksDir/u);
});

test('opening installed content performs a cache-backed filesystem revalidation', () => {
  assert.match(rendererSource, /getModsWithoutSync/u);
  assert.match(rendererSource, /loadGeneration !== this\.modsLoadGeneration/u);
  assert.match(rendererSource, /installedContentSnapshotSignature/u);
  assert.match(mainSource, /modContext\.resourcepacksDir,[\s\S]*?modContext\.shaderpacksDir/u);
});
