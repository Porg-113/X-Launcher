const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('app.parts/part-01.jsfrag', 'utf8');
function fixture(random = 0) {
  let now = 2000000000000, shown = 0, listener;
  const saved = new Map();
  const dialog = { open: false, showModal() { shown++; this.open = true; }, close() { this.open = false; } };
  const dismiss = {};
  const methods = source.slice(source.indexOf('  async prepareCommunityUpdateReminder() {'), source.indexOf('  completeStartupUiInitialization() {'));
  const instance = vm.runInNewContext('new (class {' + methods + '})()', {
    Date: { now: () => now }, Math: { random: () => random },
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    document: { addEventListener: (_, fn) => { listener = fn; }, getElementById: id => id === 'community-welcome' ? dialog : dismiss, querySelectorAll: () => [] },
    window: { setTimeout: fn => fn(), electronAPI: { getAppVersion: async () => ({success: true, version: '1.5.0'}) } }
  });
  return { instance, saved, dialog, click: event => listener(event), count: () => shown, advance: value => { now += value; } };
}
test('ordinary tab clicks above the five percent threshold show no reminder', () => {
  const f = fixture(0.999); f.instance.maybeShowCommunityReminder({ testMode: false }); assert.equal(f.count(), 0);
});
test('successful reminder persists cooldown on display and shows once per session', () => {
  const f = fixture(); f.instance.maybeShowCommunityReminder({ testMode: false }); assert.equal(f.count(), 1);
  assert.ok(f.saved.has('xLauncherCommunityLastShownAt'));
  f.dialog.close(); f.advance(8 * 86400000); f.instance.maybeShowCommunityReminder({ testMode: false }); assert.equal(f.count(), 1);
});
test('cooldown survives session restart and allows a later random reminder', () => {
  const f = fixture(); f.instance.maybeShowCommunityReminder({ testMode: false }); f.dialog.close(); f.instance.communityReminderShown = false;
  f.advance(30 * 60000); f.instance.maybeShowCommunityReminder({ testMode: false }); assert.equal(f.count(), 1);
  f.advance(31 * 60000); f.instance.maybeShowCommunityReminder({ testMode: false }); assert.equal(f.count(), 2);
});

test('first start of a version shows once, ignoring the random cooldown', async () => {
  const f = fixture(0.99);
  f.saved.set('xLauncherCommunityLastShownAt', '2000000000000');
  await f.instance.prepareCommunityUpdateReminder();
  assert.equal(f.count(), 1);
  assert.equal(f.saved.get('xLauncherCommunityShownVersion'), '1.5.0');
  f.dialog.close(); f.instance.communityReminderShown = false;
  await f.instance.prepareCommunityUpdateReminder();
  assert.equal(f.count(), 1);
});
test('changed version triggers another guaranteed update invitation', async () => {
  const f = fixture(0.99);
  f.saved.set('xLauncherCommunityShownVersion', '1.4.0');
  await f.instance.prepareCommunityUpdateReminder();
  assert.equal(f.count(), 1);
  assert.equal(f.saved.get('xLauncherCommunityShownVersion'), '1.5.0');
});
test('five percent chance permits eligible tab reminders', () => {
  const f = fixture(0.049); f.instance.maybeShowCommunityReminder({ testMode: false }); assert.equal(f.count(), 1);
});

test('button test mode bypasses persisted cooldown and session limit on every click', () => {
  const f = fixture(0.999);
  f.saved.set('xLauncherCommunityLastShownAt', '2000000000000');
  f.instance.communityReminderShown = true;
  f.instance.maybeShowCommunityReminder({ testMode: true }); assert.equal(f.count(), 1);
  f.dialog.close();
  f.instance.maybeShowCommunityReminder({ testMode: true }); assert.equal(f.count(), 2);
});

test('navigation clicks trigger reminders directly without waiting for async startup', () => {
  const navSource = fs.readFileSync('app.parts/part-02.jsfrag', 'utf8');
  const method = navSource.slice(navSource.indexOf('  setupNavigation() {'), navSource.indexOf('  setupReactBitsMotion() {'));
  let handler, reminders = 0;
  const nav = {addEventListener: (_, fn) => {handler = fn;}, getAttribute: () => 'mods'};
  const instance = vm.runInNewContext('new (class {' + method + '})()', {
    document: {querySelectorAll: () => [nav], querySelector: () => nav}
  });
  instance.activateSection = () => {};
  instance.scheduleScrollFadeUpdate = () => {};
  instance.maybeShowCommunityReminder = () => {reminders++;};
  instance.setupNavigation();
  assert.equal(reminders, 0);
  handler(); handler();
  assert.equal(reminders, 2);
});
