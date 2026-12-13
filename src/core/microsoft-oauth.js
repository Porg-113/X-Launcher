'use strict';

const crypto = require('crypto');

const MICROSOFT_REDIRECT_URI = 'https://login.live.com/oauth20_desktop.srf';
const MICROSOFT_AUTHORIZE_URL = 'https://login.live.com/oauth20_authorize.srf';

function toBase64Url(value) {
  return Buffer.from(value).toString('base64')
    .replace(/=/gu, '')
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_');
}

function createMicrosoftAuthorizationRequest(clientId) {
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const state = toBase64Url(crypto.randomBytes(24));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const url = new URL(MICROSOFT_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: String(clientId),
    response_type: 'code',
    response_mode: 'query',
    redirect_uri: MICROSOFT_REDIRECT_URI,
    scope: 'service::user.auth.xboxlive.com::MBI_SSL offline_access',
    prompt: 'select_account',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  }).toString();

  return { url: url.toString(), state, codeVerifier };
}

function parseMicrosoftAuthorizationRedirect(redirectUrl, expectedState) {
  const url = new URL(String(redirectUrl));
  const redirect = new URL(MICROSOFT_REDIRECT_URI);
  if (url.origin !== redirect.origin || url.pathname !== redirect.pathname) {
    return null;
  }

  if (url.searchParams.get('state') !== expectedState) {
    throw new Error('Microsoft-Login konnte nicht sicher bestätigt werden.');
  }

  const error = url.searchParams.get('error');
  if (error) {
    const description = url.searchParams.get('error_description') || error;
    throw new Error(`Microsoft-Login fehlgeschlagen: ${description}`);
  }

  const code = url.searchParams.get('code');
  if (!code) {
    throw new Error('Microsoft hat keinen Anmeldecode zurückgegeben.');
  }

  return { code };
}

module.exports = {
  MICROSOFT_REDIRECT_URI,
  createMicrosoftAuthorizationRequest,
  parseMicrosoftAuthorizationRedirect
};