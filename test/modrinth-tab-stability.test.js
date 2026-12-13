'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const readSplitSource = require('./read-split-source');

const root = path.join(__dirname, '..');
const rendererSource = readSplitSource(path.join(root, 'app.js'));
const styles = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');

test('switching Modrinth content types cancels stale work and resets virtualization', () => {
  const typeHandler = rendererSource.slice(
    rendererSource.indexOf('handleModrinthTypeChange(event)'),
    rendererSource.indexOf('\n  setDownloadProvider(provider)')
  );

  const invalidateIndex = typeHandler.indexOf('this.modrinthSearchRequestId += 1;');
  const assignTypeIndex = typeHandler.indexOf('this.modrinthProjectType = nextProjectType;');
  assert.ok(invalidateIndex >= 0 && assignTypeIndex > invalidateIndex);
  assert.match(typeHandler, /nextProjectType === this\.modrinthProjectType/u);
  assert.match(typeHandler, /cancelAnimationFrame\(this\.modrinthVirtualScrollFrame\)/u);
  assert.match(typeHandler, /clearTimeout\(this\.modrinthVirtualScrollTimer\)/u);
  assert.match(typeHandler, /this\.modrinthResults = \[\];[\s\S]*this\.modrinthVirtualRangeKey = '';/u);
  assert.match(typeHandler, /scrollHost\.scrollTop = 0/u);
  assert.match(typeHandler, /this\.searchModrinthMods\(\{ showLoading: false \}\)/u);
  assert.doesNotMatch(typeHandler, /forceRefresh: true/u);
});

test('every Modrinth project type uses the same card height', () => {
  assert.match(rendererSource, /getModrinthResultRowHeight\(containerWidth = 900\) \{\s*return Number\(containerWidth \|\| 0\) >= 700 \? 108 : 168;/u);
  assert.doesNotMatch(rendererSource, /this\.modrinthProjectType === 'modpack'\s*\?\s*\(.*250/u);
  assert.doesNotMatch(rendererSource, /this\.modrinthProjectType === 'resourcepack'\s*\?/u);
  assert.match(styles, /\.modrinth-results > \.mod-item \.modrinth-pack-target \{[\s\S]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\);[\s\S]*max-height: 76px;/u);
});

test('startup preloads Modrinth and the tab reuses its loaded state', () => {
  const startupLoader = rendererSource.slice(
    rendererSource.indexOf('async loadGameData()'),
    rendererSource.indexOf('\n  async loadGameDataForCurrentPerformanceMode()')
  );
  assert.match(startupLoader, /ensureSectionDataLoaded\('modrinth'\)/u);
  const lazyLoader = rendererSource.slice(rendererSource.indexOf('async ensureSectionDataLoaded(sectionId)'));
  assert.match(lazyLoader, /case 'modrinth':[\s\S]*?await this\.searchModrinthMods\(\{ showLoading: false \}\)/u);
  assert.match(lazyLoader, /if \(this\.loadedSections\.has\(sectionKey\)\) return/u);
});
