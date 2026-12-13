'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  MICROSOFT_REDIRECT_URI,
  createMicrosoftAuthorizationRequest,
  parseMicrosoftAuthorizationRedirect
} = require('../src/core/microsoft-oauth');

test('Microsoft sign-in uses authorization code with PKCE and prompts for account choice', () => {
  const request = createMicrosoftAuthorizationRequest('test-client-id');
  const url = new URL(request.url);
  const expectedChallenge = crypto.createHash('sha256').update(request.codeVerifier).digest('base64')
    .replace(/=/gu, '')
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_');

  assert.equal(url.origin, 'https://login.live.com');
  assert.equal(url.pathname, '/oauth20_authorize.srf');
  assert.equal(url.searchParams.get('client_id'), 'test-client-id');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), 'service::user.auth.xboxlive.com::MBI_SSL offline_access');
  assert.equal(url.searchParams.get('prompt'), 'select_account');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), expectedChallenge);
  assert.equal(url.searchParams.get('redirect_uri'), MICROSOFT_REDIRECT_URI);
});

test('Microsoft OAuth redirect validates origin and state before accepting a code', () => {
  assert.deepEqual(
    parseMicrosoftAuthorizationRedirect(`${MICROSOFT_REDIRECT_URI}?code=auth-code&state=expected`, 'expected'),
    { code: 'auth-code' }
  );
  assert.equal(parseMicrosoftAuthorizationRedirect('https://login.live.com/other?code=x&state=expected', 'expected'), null);
  assert.throws(
    () => parseMicrosoftAuthorizationRedirect(`${MICROSOFT_REDIRECT_URI}?code=auth-code&state=wrong`, 'expected'),
    /could not be confirmed|nicht sicher bestätigt/i
  );
});

test('Microsoft OAuth errors and missing codes are surfaced', () => {
  assert.throws(
    () => parseMicrosoftAuthorizationRedirect(`${MICROSOFT_REDIRECT_URI}?error=access_denied&state=expected`, 'expected'),
    /access_denied/
  );
  assert.throws(
    () => parseMicrosoftAuthorizationRedirect(`${MICROSOFT_REDIRECT_URI}?state=expected`, 'expected'),
    /Anmeldecode/
  );
});