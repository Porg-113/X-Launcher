'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const readSource = require('./read-split-source');
const renderer = readSource(path.join(__dirname, '..', 'app.js'));
const main = readSource(path.join(__dirname, '..', 'src/main.js'));
function method(name, next) {
  return renderer.slice(renderer.indexOf(`  ${name}(`), renderer.indexOf(`  ${next}(`));
}
test('renderer ignores saved and requested German or automatic language', () => {
  for (const name of ['readLanguagePreference', 'resolveLanguagePreference', 'getSystemLanguage', 'readLanguagePreferenceFromValue']) {
    const start = renderer.indexOf(`  ${name}(`);
    const source = renderer.slice(start, renderer.indexOf('\n  }', start) + 4);
    const policy = vm.runInNewContext('({' + source + '})');
    for (const value of ['de', 'auto', 'en', undefined]) assert.equal(policy[name](value), 'en');
  }
});
test('main process reports and persists English for old preferences and IPC requests', () => {
  let saved;
  const source = main.slice(main.indexOf('function normalizeLanguagePreference('), main.indexOf('function isDebugModeEnabled('));
  const policy = vm.runInNewContext(source + '; ({getLanguageConfig, setLanguagePreference})', {
    readLauncherConfig: () => ({ languagePreference: 'de' }),
    writeLauncherConfig: value => { saved = value; }
  });
  assert.equal(policy.getLanguageConfig().preference, 'en');
  for (const input of ['de', 'auto', 'en']) {
    assert.equal(policy.setLanguagePreference(input).language, 'en');
    assert.equal(saved.languagePreference, 'en');
  }
});
test('translations preserve English labels and cover community and performance copy', () => {
  const constants = renderer.slice(renderer.indexOf('const X_LAUNCHER_DE_TO_EN_TEXT'), renderer.indexOf('class LauncherLoadingManager'));
  const methods = renderer.slice(renderer.indexOf('  translateGermanText('), renderer.indexOf('  hexToRgb('));
  const translator = vm.runInNewContext(constants + '; new (class {' + methods + '})()');
  for (const text of ['Shader', 'Shaders', 'Downloads', 'Join Discord. Subscribe on YouTube.']) assert.equal(translator.translateGermanText(text), text);
  assert.equal(translator.translateGermanText('Discord beitreten'), 'Join Discord');
  assert.equal(translator.translateGermanText('3D-Vorschauen und vollst\u00e4ndiges Laden sind aktiv.'), '3D previews and full loading are enabled.');
});
