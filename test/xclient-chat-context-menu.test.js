'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const partsDir = path.join(__dirname, '..', 'scripts', 'build-x-launcher-menu-mod.parts');
const source = fs.readdirSync(partsDir)
  .filter((name) => name.endsWith('.jsfrag'))
  .sort()
  .map((name) => fs.readFileSync(path.join(partsDir, name), 'utf8'))
  .join('');
const launcherSource = fs.readFileSync(
  path.join(__dirname, '..', 'src', 'main.parts', 'part-01.jsfrag'),
  'utf8'
);

test('chat context menu is permanent and keeps player actions tied to authenticated senders', () => {
  assert.match(source, /parent\.source\(\) == GuiMessageSource\.PLAYER/u);
  assert.match(source, /parent\.source\(\) == GuiMessageSource\.SYSTEM_SERVER/u);
  assert.match(source, /profile\.name\(\)/u);
  assert.match(source, /message\.signedContent\(\)/u);
  assert.match(source, /filterMask\.applyWithFormatting\(message\.signedContent\(\)\)/u);
  assert.match(source, /signedMessageData\.get\(signature\)/u);
  assert.match(source, /getPlayerInfoIgnoreCase\(trimmed\)/u);
  assert.match(source, /return playerMessage != null \? playerMessage : copyOnlyMessage\(parent\.content\(\)\)/u);
  assert.match(source, /return copyOnlyMessage\(parent\.content\(\)\)/u);
  assert.match(source, /if \(message\.playerName\(\)\.isBlank\(\)\)/u);
  assert.doesNotMatch(source, /chatContextMenuEnabled|contextMenuEnabled/u);
});

test('multiplayer chat resolves signed, disguised, and plugin-formatted player messages', () => {
  assert.match(source, /method = "handleDisguisedChatMessage"/u);
  assert.match(source, /rememberDisguisedMessage\(message, chatType\)/u);
  assert.match(source, /chatType\.name\(\)\.getString\(\)/u);
  assert.match(source, /chatType\.decorate\(message\)/u);
  assert.match(source, /connection\.getOnlinePlayers\(\)/u);
  assert.match(source, /isMessageSeparator\(text\.charAt\(cursor\)\)/u);
  assert.match(source, /separator == '\\u00BB'/u);
  assert.match(source, /separator == '\\u2192'/u);
  assert.match(source, /displayedText\.substring\(best\.messageStart\(\)\)\.trim\(\)/u);
  assert.match(source, /hoverEvent instanceof HoverEvent\.ShowEntity showEntity/u);
  assert.match(source, /connection\.getPlayerInfo\(showEntity\.entity\(\)\.uuid\)/u);
  assert.match(source, /component\.getStyle\(\)\.getInsertion\(\)/u);
  assert.match(source, /leadingOnlinePlayerMessage\(content\.getString\(\), connection\)/u);
  assert.match(source, /GENERIC_SENDER_BEFORE_SEPARATOR/u);
  assert.match(source, /genericServerPlayerMessage\(content\.getString\(\), connection\)/u);
});

test('chat context menu follows native chat scaling, scrolling, and text hit bounds', () => {
  assert.match(source, /minecraft\.options\.chatScale\(\)\.get\(\)/u);
  assert.match(source, /xclient\$getChatScrollbarPos\(\)/u);
  assert.match(source, /minecraft\.font\.width\(line\.content\(\)\)/u);
  assert.match(source, /menuScale = Math\.max\(0\.01F, minecraft\.options\.chatScale\(\)\.get\(\)\.floatValue\(\)\)/u);
  assert.match(source, /clickY \+ renderedHeight <= screen\.height \? clickY : clickY - renderedHeight/u);
  assert.match(source, /screen\.width - renderedWidth/u);
  assert.match(source, /pose\.scale\(menuScale\)/u);
  assert.match(source, /\(mouseX - menuX\) \/ menuScale/u);
});

test('chat context actions copy only message text and prepare an unsent private message', () => {
  assert.match(source, /setClipboard\(action\.message\(\)\)/u);
  assert.match(source, /prepareCommand\(input, "\/msg " \+ action\.playerName\(\) \+ " "\)/u);
  assert.match(source, /closeOnEscape/u);
  assert.match(source, /extractRenderStateWithTooltipAndSubtitles/u);
  assert.match(source, /xclient\$hidePlayerDataHoverX/u);
  assert.match(source, /removePlayerDataHover\(/u);
  assert.match(source, /getHoverEvent\(\) instanceof HoverEvent\.ShowEntity/u);
  assert.match(source, /withHoverEvent\(null\)/u);
  assert.match(source, /rebindDisplayedMessage\(content, replacement\)/u);
});

test('chat context menu uses English labels and exposes TPA only from the server command tree', () => {
  assert.match(source, /Component\.literal\("Copy message"\)/u);
  assert.match(source, /Component\.literal\("Message player"\)/u);
  assert.match(source, /Component\.literal\("TPA to player"\)/u);
  assert.match(source, /Component\.literal\("TPA player here"\)/u);
  assert.match(source, /connection\.getCommands\(\)\.getRoot\(\)\.getChildren\(\)/u);
  assert.match(source, /serverSupportsCommand\(connection, "tpa"\)/u);
  assert.match(source, /serverSupportsCommand\(connection, "tpahere"\)/u);
  assert.match(source, /prepareCommand\(input, "\/tpa " \+ action\.playerName\(\)\)/u);
  assert.match(source, /prepareCommand\(input, "\/tpahere " \+ action\.playerName\(\)\)/u);
  assert.doesNotMatch(source, /sendServerCommand/u);
});

test('launcher catalogue version matches the bundled X Client mod version', () => {
  const builtVersion = source.match(/const MOD_VERSION = '([^']+)'/u)?.[1];
  const catalogueVersion = launcherSource.match(/const X_CLIENT_MOD_VERSION = '([^']+)'/u)?.[1];
  assert.ok(builtVersion);
  assert.equal(catalogueVersion, builtVersion);
});
