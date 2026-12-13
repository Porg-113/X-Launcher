const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');
const root = path.join(__dirname, '..');
const main = readSplitSource(path.join(root, 'src/main.js'));

test('owner access requires the current verified Minecraft session', () => {
  const method = main.slice(main.indexOf('async function hasVerifiedOwnerSession()'), main.indexOf("registerIpcHandler('get-hosting-capabilities'"));
  assert.match(method, /if \(!hasAdminPermission\(\)\) return false/);
  assert.match(method, /await hasVerifiedMinecraftSession\(\)/);
  assert.doesNotMatch(main, /__currentPlayerBackendState|__writeAdminDirectory|__ipcHandlers/);
  assert.equal((main.match(/function registerIpcHandler\(/g) || []).length, 1);
  assert.equal((main.match(/function writeAdminDirectory\(/g) || []).length, 1);
});
