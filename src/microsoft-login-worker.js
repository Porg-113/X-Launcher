'use strict';

const { parentPort, workerData } = require('worker_threads');
const { Authflow, Titles } = require('prismarine-auth');
const { MICROSOFT_REDIRECT_URI } = require('./core/microsoft-oauth');

const fetchImpl = globalThis.fetch || require('node-fetch');
let handlingCode = false;

parentPort.on('message', async (message) => {
  if (handlingCode || message?.type !== 'authorization-code') {
    return;
  }
  handlingCode = true;

  try {
    const tokenResponse = await fetchImpl('https://login.live.com/oauth20_token.srf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: Titles.MinecraftJava,
        grant_type: 'authorization_code',
        code: String(message.code || ''),
        code_verifier: workerData.codeVerifier,
        redirect_uri: MICROSOFT_REDIRECT_URI,
        scope: 'service::user.auth.xboxlive.com::MBI_SSL offline_access'
      })
    });
    const token = await tokenResponse.json();
    if (!tokenResponse.ok || !token.access_token || !token.refresh_token) {
      throw new Error(token.error_description || token.error || 'Microsoft hat kein Zugriffstoken zurückgegeben.');
    }

    const authFlow = new Authflow(
      workerData.authCacheId,
      workerData.authCacheDirectory,
      {
        flow: 'sisu',
        authTitle: Titles.MinecraftJava,
        deviceType: 'Win32',
        forceRefresh: true
      }
    );
    await authFlow.msa.cache.setCachedPartial({
      token: {
        ...token,
        obtainedOn: Date.now()
      }
    });

    const javaToken = await authFlow.getMinecraftJavaToken({
      fetchProfile: true,
      fetchEntitlements: true
    });
    const profile = javaToken?.profile;
    if (!javaToken?.token || !profile?.id || !profile?.name) {
      throw new Error('Minecraft-Profil konnte nach der Microsoft-Anmeldung nicht geladen werden.');
    }

    parentPort.postMessage({
      type: 'success',
      profile: {
        accessToken: javaToken.token,
        uuid: profile.id,
        username: profile.name
      }
    });
  } catch (error) {
    parentPort.postMessage({
      type: 'failure',
      error: String(error?.message || error || 'Microsoft-Anmeldung fehlgeschlagen.')
    });
  } finally {
    parentPort.close();
  }
});