'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = path.join(__dirname, '..');

if (process.env.X_STARTUP_PROBE_CHILD !== '1') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'launcher-presentation-'));
  const env = { ...process.env, X_STARTUP_PROBE_CHILD: '1', X_STARTUP_PROBE_DATA: directory,
    X_STARTUP_PROBE_CONTENT: process.argv.includes('--content') ? '1' : '' };
  delete env.ELECTRON_RUN_AS_NODE;
  const logPath = path.join(directory, 'probe.log');
  const output = fs.openSync(logPath, 'w');
  const result = require('node:child_process').spawnSync(require('electron'), [__filename], {
    env, stdio: ['ignore', output, output], timeout: 20000, windowsHide: true
  });
  fs.closeSync(output);
  process.stdout.write(fs.readFileSync(logPath, 'utf8'));
  fs.rmSync(directory, { recursive: true, force: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
} else {
  const { app, BrowserWindow, ipcMain, Menu } = require('electron');
  const vm = require('node:vm');
  const assert = require('node:assert/strict');
  const readSplitSource = require('../test/read-split-source');
  app.setPath('userData', process.env.X_STARTUP_PROBE_DATA);
  const started = Date.now();
  let window;
  const profile = { id: 'preferred', name: 'Einstellungen', versionId: 'fabric-loader-0.18.4-26.3' };
  const responses = {
    'get-packs': { success: true, activePackId: profile.id, standardVersionId: profile.versionId, packs: [profile] },
    'get-user-info': { username: 'StartupProbe', uuid: '0123456789abcdef0123456789abcdef', accessToken: 'offline-token', loginSource: 'offline' },
    'get-accounts': { success: true, accounts: [], activeAccountId: '' },
    'get-theme-config': { success: true, configured: true, primaryColor: '#66aaff' },
    'has-minecraft-installation': true,
    'get-minecraft-path': process.env.X_STARTUP_PROBE_DATA,
    'get-skin-config': { success: true, skins: [], activeSkin: null },
    'get-cape-config': { success: true, customCapes: [], ownedCapes: [] },
    'get-hosting-capabilities': { success: true, hosting: false },
    'get-mods-without-sync': [{ id: 'probe-mod', projectId: 'probe-mod', name: 'Probe-Mod 123!',
      fileName: 'probe.jar', enabled: true, projectType: 'mod', compatible: true }],
    'search-modrinth-mods': { success: true, projectType: 'mod', results: [
      { projectId: 'probe-search', title: 'Probe Result', versions: ['26.3'], projectType: 'mod', downloads: 1 }
    ], totalHits: 1, hasMore: false },
    'get-content-operation-statuses': [],
    'get-window-group-state': { count: 1, activeSectionId: 'dashboard' }
  };
  const preload = fs.readFileSync(path.join(root, 'src/preload.js'), 'utf8');
  const channels = new Set([...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map(match => match[1]));
  for (const channel of channels) {
    ipcMain.handle(channel, async () => {
      // Profiles must render even if online version discovery and Java probing never finish.
      if (channel === 'get-available-versions' || channel === 'get-launcher-status') return new Promise(() => {});
      if (channel === 'renderer-ready') {
        window.__xLauncherContentReady = true;
        window.__xLauncherShowWhenReady();
        return { success: true };
      }
      return Object.hasOwn(responses, channel) ? responses[channel] : { success: true };
    });
  }
  const deadline = setTimeout(() => { console.error('Startup presentation timed out'); app.exit(1); }, 12000);
  class ProbeWindow extends BrowserWindow {
    show() {
      this.webContents.executeJavaScript(`({
        mainVisible: document.getElementById('main-screen').classList.contains('active'),
        profiles: Array.from(document.getElementById('start-pack-select').options).map(option => option.value),
        selected: document.getElementById('start-pack-select').value,
        loaderHidden: document.getElementById('loading-overlay').classList.contains('hidden'),
        background: getComputedStyle(document.body).backgroundColor,
        rootBackground: getComputedStyle(document.documentElement).backgroundColor
      })`).then(async state => {
        assert.equal(state.mainVisible, true);
        assert.ok(state.profiles.includes(profile.id));
        assert.equal(state.selected, profile.id);
        assert.equal(state.loaderHidden, true);
        for (const color of [state.background, state.rootBackground]) {
          assert.ok(Math.max(...color.match(/[\d.]+/g).slice(0, 3).map(Number)) < 40, color);
        }
        console.log(JSON.stringify({ readyMs: Date.now() - started, ...state }));
        const profileName = await this.webContents.executeJavaScript(`(() => {
          const option = document.querySelector('#start-pack-select option[value="preferred"]');
          window.launcher.language = 'en';
          window.launcher.applyRuntimeLocalization(option);
          return option.textContent;
        })()`);
        assert.equal(profileName, profile.name, 'custom profile names must survive runtime localization');
        if (process.env.X_STARTUP_PROBE_CONTENT === '1') {
          const content = await this.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            const start = Date.now();
            const check = () => {
              const launcher = window.launcher;
              if (launcher?.loadedSections.has('mods') && launcher.loadedSections.has('modrinth')) {
                resolve({ mods: launcher.mods.length, modrinth: launcher.modrinthResults.length,
                  profile: launcher.packsConfig.activePackId });
              } else if (Date.now() - start > 8000) reject(new Error('Startup content did not finish'));
              else setTimeout(check, 50);
            };
            check();
          })`);
          assert.equal(content.mods, 1);
          assert.equal(content.modrinth, 1);
          assert.equal(content.profile, profile.id);
          const modTitle = await this.webContents.executeJavaScript("document.querySelector('#mods-list h4')?.textContent");
          assert.equal(modTitle, 'Probe Mod');
          console.log(JSON.stringify({ contentReadyMs: Date.now() - started, ...content }));
        }
        const colors = await this.webContents.executeJavaScript(`(() => {
          const values = { red: 140, green: 60, blue: 220 };
          for (const [channel, value] of Object.entries(values)) {
            const slider = document.getElementById(channel + '-slider');
            slider.value = value;
            slider.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return {
            sliders: Object.keys(values).map(channel => Number(document.getElementById(channel + '-slider').value)),
            labels: Object.keys(values).map(channel => Number(document.getElementById(channel + '-value').textContent)),
            color: getComputedStyle(document.documentElement).getPropertyValue('--primary-color').trim()
          };
        })()`);
        assert.deepEqual(colors.sliders, [140, 60, 220]);
        assert.deepEqual(colors.labels, colors.sliders);
        assert.equal(colors.color, '#8c3cdc');
        console.log(JSON.stringify({ colorControls: colors }));
        clearTimeout(deadline);
        this.destroy();
        setTimeout(() => app.exit(0), 50);
      }).catch(error => { console.error(error); this.destroy(); app.exit(1); });
    }
  }
  app.whenReady().then(() => {
    const main = readSplitSource(path.join(root, 'src/main.js'));
    const start = main.indexOf('function createWindow()'), end = main.indexOf('\nfunction resolveLauncherIconPath()', start);
    const create = vm.runInNewContext(`(${main.slice(start, end)})`, {
      BrowserWindow: ProbeWindow, resolveLauncherIconPath: () => '',
      getThemeConfig: () => ({ configured: true, primaryColor: '#66aaff' }), hasCurrentRendererBundle: () => true,
      launcherWindows: new Set(), windowCreateCount: 0, mainWindow: null,
      path, __dirname: path.join(root, 'src'), Menu, logger: { error: console.error },
      getLiveLauncherWindows: () => [],
      scheduleWindowGroupStateSync() {}, sendWindowStateToRenderer() {}, sendWindowGroupStateToRenderer() {}
    });
    window = create();
  }).catch(error => { console.error(error); app.exit(1); });
}
