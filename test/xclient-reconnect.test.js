'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const readSplitSource = require('./read-split-source');

const source = readSplitSource(path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.js'));

test('Reconnect uses the shared card toggle and editor with a functional pause-menu button', () => {
  assert.match(source, /new Module\("reconnect", "Reconnect", "Pause Menu"/u);
  assert.match(source, /!isModuleEditorClick\(event\.x\(\), event\.y\(\), index\) && clickedModule\.toggleable/u);
  assert.doesNotMatch(source, /"reconnect"\.equals\(moduleId\)\) return true;/u);
  assert.match(source, /isModuleEnabled\("reconnect"\) && disconnectButton != null/u);
  assert.match(source, /Component\.literal\("Reconnect"\), button -> XLauncherMenuClient\.reconnectCurrentSession\(\)/u);
});

test('Reconnect closes the old connection before reconnecting exactly once', () => {
  assert.match(source, /client\.level\.disconnect\(ClientLevel\.DEFAULT_QUIT_MESSAGE\);/u);
  assert.match(source, /client\.disconnect\(progress, true\);/u);
  assert.match(source, /!closingConnection\.isConnected\(\) && !closingConnection\.isConnecting\(\)/u);
  assert.match(source, /client\.level == null && client\.player == null && client\.getConnection\(\) == null/u);
  assert.match(source, /if \(connectStarted \|\| server == null\) return;/u);
  assert.match(source, /!\(client\.gui\.screen\(\) instanceof ConnectScreen\)/u);
  assert.match(source, /ConnectScreen\.startConnecting\(new TitleScreen\(\), client, ServerAddress\.parseString\(server\.ip\), server, false, null\)/u);
  assert.match(source, /ReconnectController\.handleLoginFailure\(minecraft, serverData, details == null \? null : details\.reason\(\)\)/u);
  assert.match(source, /if \(reconnecting\) clearServerReconnectState\(\);[\s\S]*?return false;/u);
  assert.doesNotMatch(source, /delayedExecutor|SERVER_RECONNECT_DELAY_MS|duplicateFallbackUsed/u);
  assert.match(source, /getDeclaredField\("storageSource"\)/u);
  assert.match(source, /createWorldOpenFlows\(\)\.openWorld\(levelId/u);
});

test('Reconnect preserves the applied server pack through Minecraft transfer state', () => {
  assert.match(source, /Minecraft's transfer flag to keep the already-applied server pack/u);
  assert.match(source, /connectionClosed && clientCleared/u);
  assert.match(source, /reuseLoadedPack\(UUID id, URL url, String hash, PackLoadFeedback feedback\)/u);
  assert.match(source, /reconnecting && fingerprint\.equals\(ACTIVE_SERVER_PACKS\.get\(id\)\)/u);
  assert.match(source, /PackLoadFeedback\.FinalResult\.APPLIED/u);
  assert.match(source, /if \(ReconnectController\.reuseLoadedPack\(id, url, hash, packFeedback\)\) callback\.cancel\(\);/u);
  assert.match(source, /serverPackReloadSucceeded\(\)/u);
  assert.match(source, /serverPacksCleared\(\)/u);
  assert.doesNotMatch(source, /cleanupAfterDisconnect[^\n]*cancellable|preservePackCleanup|packCleanupComplete/u);
});
