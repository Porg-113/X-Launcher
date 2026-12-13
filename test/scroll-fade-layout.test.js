'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const readSplitSource = require('./read-split-source');
const renderer = readSplitSource(path.join(__dirname, '../app.js'));
const Launcher = new Function(renderer.replace('const launcher = new MinecraftLauncher();', 'return MinecraftLauncher;'))();

test('opening a scrollable tab resets stale scaling without requiring a scroll event', () => {
  const previousWindow = global.window;
  global.window = { getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) };
  const item = {}, reset = [];
  const section = { scrollTop: 0, classList: { contains: name => name === 'active' || name === 'content-section' },
    getBoundingClientRect: () => ({ top: 0, bottom: 700, height: 700 }), querySelectorAll: () => [item] };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      getScrollFadeContainers: () => [section], getScrollFadeItems: () => [item],
      isScrollableFadeContainer: () => true, resetScrollFadeItem: value => reset.push(value)
    });
    launcher.updateScrollFade();
    assert.deepEqual(reset, [item]);
  } finally { global.window = previousWindow; }
});

test('scroll calculations use layout dimensions and do not accumulate the previous transform', () => {
  const previousWindow = global.window, previousMatrix = global.DOMMatrixReadOnly;
  const properties = new Map();
  let translate = 12, scale = 0.85;
  const item = { offsetHeight: 100, classList: { add() {} },
    style: { setProperty: (key, value) => properties.set(key, value) },
    getBoundingClientRect: () => ({ top: 640 + (100 - 100 * scale) / 2 + translate, height: 100 * scale }) };
  const section = { scrollTop: 10, classList: { contains: () => true },
    getBoundingClientRect: () => ({ top: 0, bottom: 700, height: 700 }), querySelectorAll: () => [] };
  global.window = { getComputedStyle: element => element === item ? { transform: 'current' } : { display: 'block', visibility: 'visible' } };
  global.DOMMatrixReadOnly = class { constructor() { this.m42 = translate; } };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      getScrollFadeContainers: () => [section], getScrollFadeItems: () => [item], isScrollableFadeContainer: () => true
    });
    launcher.updateScrollFade();
    const initial = [...properties];
    scale = Number(properties.get('--scroll-fade-scale'));
    translate = parseFloat(properties.get('--scroll-fade-y'));
    launcher.updateScrollFade();
    assert.deepEqual([...properties], initial);
    assert.ok(scale < 1, 'the edge effect remains active when actually scrolling');
  } finally { global.window = previousWindow; global.DOMMatrixReadOnly = previousMatrix; }
});

test('occluded-window fallback refreshes layout exactly once when animation frames are delayed', () => {
  const previousWindow = global.window, previousRaf = global.requestAnimationFrame, previousCancel = global.cancelAnimationFrame;
  let frame, fallback, updates = 0, cancelled = 0;
  global.requestAnimationFrame = callback => { frame = callback; return 7; };
  global.cancelAnimationFrame = () => { cancelled++; };
  global.window = { setTimeout: callback => { fallback = callback; return 8; }, clearTimeout() {} };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), { updateScrollFade: () => { updates++; } });
    launcher.scheduleScrollFadeUpdate();
    launcher.scheduleScrollFadeUpdate();
    fallback();
    frame();
    assert.equal(updates, 1);
    assert.equal(cancelled, 1);
    assert.equal(launcher.scrollFadeFrame, null);
  } finally { global.window = previousWindow; global.requestAnimationFrame = previousRaf; global.cancelAnimationFrame = previousCancel; }
});

test('Modrinth redraws cached results when width changes within the same row-height breakpoint', () => {
  const previousDocument = global.document;
  let replacements = 0;
  const container = { clientWidth: 900, style: {}, querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0 }), replaceChildren() { replacements++; } };
  const host = { clientWidth: 900, clientHeight: 700, getBoundingClientRect: () => ({ top: 0 }) };
  global.document = { getElementById: id => id === 'modrinth-results' ? container : host };
  try {
    const launcher = Object.assign(Object.create(Launcher.prototype), {
      modrinthResults: [], modrinthVirtualOverscanBefore: 2, modrinthVirtualOverscanAfter: 4,
      getModrinthTypeConfig: () => ({ pluralLabel: 'Mods' }), prepareMotionGroup() {}
    });
    launcher.renderModrinthResults();
    launcher.renderModrinthResults();
    assert.equal(replacements, 1);
    container.clientWidth = 800;
    launcher.renderModrinthResults();
    assert.equal(replacements, 2);
    launcher.renderModrinthResults();
    assert.equal(replacements, 2);
  } finally { global.document = previousDocument; }
});
