'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.X_LAUNCHER_ADMIN_UUID = '00000000-0000-4000-8000-000000000001';
const {
  ADMIN_UUIDS,
  clearCurrentUser,
  deriveCurrentUser,
  getCurrentUser,
  hasAdminPermission,
  setCurrentUser
} = require('../src/core/admin-state');

test('recognizes the configured admin UUID without hyphens', () => {
  const user = setCurrentUser({
    uuid: '00000000000040008000000000000001',
    username: 'AnyMinecraftName',
    isAdmin: false
  });

  assert.deepEqual(ADMIN_UUIDS, ['00000000000040008000000000000001']);
  assert.equal(user.isAdmin, true);
  assert.equal(hasAdminPermission(), true);
});

test('never trusts a stored or supplied isAdmin flag', () => {
  const user = setCurrentUser({
    uuid: '11111111-1111-1111-1111-111111111111',
    username: 'NotAnAdmin',
    isAdmin: true
  });

  assert.equal(user.isAdmin, false);
  assert.equal(hasAdminPermission(), false);
});

test('account changes and logout replace or clear admin permission', () => {
  setCurrentUser({ uuid: ADMIN_UUIDS[0], username: 'Admin' });
  assert.equal(hasAdminPermission(), true);

  setCurrentUser({ uuid: '', username: 'OfflinePlayer' });
  assert.equal(hasAdminPermission(), false);

  clearCurrentUser();
  assert.equal(getCurrentUser(), null);
  assert.equal(hasAdminPermission(), false);
  assert.equal(deriveCurrentUser(null), null);
});
