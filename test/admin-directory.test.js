'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hasPermission, normalizeState, setPermission, upsertPlayer } = require('../src/core/admin-directory');

test('registers players without storing authentication data', () => {
  const state = upsertPlayer({}, { uuid: 'aa-bb', username: 'Luca', accessToken: 'secret' }, { now: '2026-08-23T10:00:00.000Z', clientVersion: '1.4.6', online: true });
  assert.equal(state.players[0].uuid, 'AABB');
  assert.equal(state.players[0].username, 'Luca');
  assert.equal('accessToken' in state.players[0], false);
});

test('only known permissions can be granted and revoked', () => {
  let state = setPermission({}, 'aabb', 'hosting', true);
  assert.equal(hasPermission(state, 'AA-BB', 'hosting'), true);
  state = setPermission(state, 'aabb', 'hosting', false);
  assert.equal(hasPermission(state, 'aabb', 'hosting'), false);
  assert.throws(() => setPermission(state, 'aabb', 'owner', true));
});

test('supports one X Client admin menu permission while retaining legacy grants', () => {
  let state = setPermission({}, 'aabb', 'xclient_adminmenu', true);
  state = setPermission(state, 'aabb', 'xclient_xray', true);
  state = setPermission(state, 'aabb', 'xclient_mobtrack', true);
  state = setPermission(state, 'aabb', 'xclient_flight', true);
  assert.equal(hasPermission(state, 'aabb', 'xclient_adminmenu'), true);
  assert.equal(hasPermission(state, 'aabb', 'xclient_xray'), true);
  assert.equal(hasPermission(state, 'aabb', 'xclient_mobtrack'), true);
  assert.equal(hasPermission(state, 'aabb', 'xclient_flight'), true);
});

test('normalization never accepts arbitrary permission names', () => {
  const state = normalizeState({ grants: { aabb: { hosting: true, owner: true } } });
  assert.deepEqual(state.grants.AABB, { hosting: true });
});
