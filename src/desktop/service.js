'use strict';

// Runs in plain Node, outside the UI process. Existing launcher operations keep
// their tested implementations while their host APIs move to Rust/Tauri.
const { EventEmitter } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const Module = require('node:module');
const readline = require('node:readline');
const root = path.resolve(__dirname, '../..');
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const diagnosticPath = path.join(process.env.TEMP || require('node:os').tmpdir(), 'x-launcher-desktop-backend.log');
const diagnostic = fs.createWriteStream(diagnosticPath, { flags: 'a' });
diagnostic.on('error', () => {});
const stderrWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = (chunk, ...args) => { diagnostic.write(chunk); return stderrWrite(chunk, ...args); };
for (const name of ['log', 'info', 'warn', 'error', 'debug']) console[name] = (...args) => {
  process.stderr.write(args.map(value => typeof value === 'string' ? value : JSON.stringify(value)).join(' ') + '\n');
};
const handlers = new Map(), windows = new Map(), hostRequests = new Map();
const choices = new Map();
handlers.set('desktop-choice-response', (_event, id, response) => {
  const choice = choices.get(id);
  if (choice && Number.isInteger(response) && response >= 0 && response < choice.count) {
    choices.delete(id); choice.resolve({ response });
  }
  return { success: true };
});
let nextHost = 1, nextWindow = 1;
function host(method, ...args) {
  return new Promise((resolve, reject) => {
    const id = nextHost++;
    hostRequests.set(id, { resolve, reject });
    send({ type: 'host', id, method, args });
  });
}
function action(id, name) { void host('window.action', id, name).catch(error => console.warn(error.message)); }

class Window extends EventEmitter {
  constructor(options = {}) {
    super(); this.options = options; this.id = nextWindow++; this.destroyed = false;
    this.visible = Boolean(options.show); this.maximized = false; this.minimized = false;
    this.webContents = new EventEmitter();
    Object.assign(this.webContents, {
      id: this.id, isDestroyed: () => this.destroyed,
      send: (channel, ...args) => send({ type: 'event', channel, args }),
      setWindowOpenHandler: handler => { this.popupHandler = handler; },
      openDevTools() {}, getURL: () => this.url || '',
      executeJavaScript: () => Promise.reject(new Error('Backend JavaScript cannot execute in the UI'))
    });
    windows.set(this.id, this);
  }
  static fromWebContents(contents) { return windows.get(contents?.id); }
  static getAllWindows() { return [...windows.values()].filter(window => !window.destroyed); }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isMinimized() { return this.minimized; }
  isMaximized() { return this.maximized; }
  isFullScreen() { return false; }
  getBounds() { return { x: 0, y: 0, width: this.options.width || 1200, height: this.options.height || 800 }; }
  getContentBounds() { return this.getBounds(); }
  loadFile() { setImmediate(() => { this.emit('ready-to-show'); this.webContents.emit('did-finish-load'); }); return Promise.resolve(); }
  async loadURL(url) {
    this.url = url;
    await host('window.create', this.id, { title: this.options.title, width: this.options.width, height: this.options.height }, url);
    this.emit('ready-to-show'); this.webContents.emit('did-finish-load');
  }
  show() { this.visible = true; action(this.id, 'show'); this.emit('show'); }
  hide() { this.visible = false; action(this.id, 'hide'); this.emit('hide'); }
  focus() { action(this.id, 'focus'); }
  center() { if (this.url) action(this.id, 'center'); }
  minimize() { this.minimized = true; action(this.id, 'minimize'); this.emit('minimize'); }
  maximize() { this.maximized = true; action(this.id, 'maximize'); this.emit('maximize'); }
  unmaximize() { this.maximized = false; action(this.id, 'unmaximize'); this.emit('unmaximize'); }
  restore() { this.minimized = false; action(this.id, 'restore'); this.emit('restore'); }
  close() {
    let prevented = false;
    this.emit('close', { preventDefault() { prevented = true; } });
    if (!prevented) this.destroy();
  }
  destroy() { if (this.destroyed) return; this.destroyed = true; action(this.id, 'destroy'); this.emit('closed'); windows.delete(this.id); }
}
const app = new EventEmitter();
Object.assign(app, {
  isPackaged: process.env.X_LAUNCHER_PACKAGED === '1',
  getVersion: () => require(path.join(root, 'package.json')).version,
  getPath: name => name === 'exe' ? process.env.X_LAUNCHER_DESKTOP_EXE || process.execPath
    : name === 'userData' ? path.join(process.env.APPDATA || require('node:os').homedir(), 'x-launcher')
      : name === 'appData' ? process.env.APPDATA : require('node:os').tmpdir(),
  whenReady: () => Promise.resolve(), requestSingleInstanceLock: () => true,
  quit() {
    let prevented = false;
    app.emit('before-quit', { preventDefault() { prevented = true; } });
    if (!prevented) void host('app.quit');
  }
});
const sessions = new Map();
const session = { fromPartition(name) {
  if (!sessions.has(name)) sessions.set(name, Object.assign(new EventEmitter(), {
    webRequest: { onBeforeRequest() {} }, clearStorageData: async () => {}, clearCache: async () => {}
  }));
  return sessions.get(name);
} };
const secretStorage = require('./secret-storage');
const powerBlocks = new Set();
let nextPowerBlock = 0;
const shim = {
  app, BrowserWindow: Window, ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  Menu: { setApplicationMenu() {} }, nativeTheme: { shouldUseDarkColors: true },
  shell: { openExternal: url => host('shell.openExternal', url), openPath: file => host('shell.openPath', file) },
  dialog: {
    showOpenDialog: (...args) => host('dialog.open', args.at(-1)),
    showMessageBox: (...args) => {
      const options = args.at(-1);
      if ((options.buttons?.length || 0) <= 2) return host('dialog.message', options);
      return new Promise(resolve => {
        const id = nextHost++;
        choices.set(id, { resolve, count: options.buttons.length });
        send({ type: 'event', channel: 'desktop-choice', args: [{ id, options }] });
      });
    }
  },
  session, safeStorage: secretStorage,
  net: { fetch: (...args) => fetch(...args) },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  powerSaveBlocker: {
    start() { const id = ++nextPowerBlock; powerBlocks.add(id); void host('power.set', true).catch(console.warn); return id; },
    stop(id) { powerBlocks.delete(id); void host('power.set', powerBlocks.size > 0).catch(console.warn); },
    isStarted: id => powerBlocks.has(id)
  }
};
const originalLoad = Module._load;
Module._load = function(name, parent, isMain) {
  if (name === 'electron') return shim;
  if (name === 'electron-updater') return { autoUpdater: require('./updater')({ app, host }) };
  return originalLoad.call(this, name, parent, isMain);
};
// Prelaunch/update handoff is owned by the native host, never a second shell.
process.env.X_LAUNCHER_RUST_PRELAUNCH = '1';
process.resourcesPath = root;
process.argv.push('--x-launcher-preflight-complete');
require('../main.js');
const input = readline.createInterface({ input: process.stdin });
input.on('line', async line => {
  let message;
  try {
    message = JSON.parse(line);
    if (message.type === 'host-reply') {
      const pending = hostRequests.get(message.id);
      hostRequests.delete(message.id);
      if (message.error) pending?.reject(new Error(message.error)); else pending?.resolve(message.result);
      return;
    }
    if (message.type === 'window-event') {
      const window = windows.get(message.windowId);
      if (message.event === 'state' && window) {
        window.maximized = Boolean(message.maximized); window.minimized = Boolean(message.minimized);
        window.webContents.send('window-state-changed', { maximized: window.maximized, minimized: window.minimized, fullScreen: false });
      }
      if (message.event === 'will-navigate') window?.webContents.emit('will-navigate', { preventDefault() {} }, message.url);
      if (message.event === 'closed' && window && !window.destroyed) {
        window.emit('close', { preventDefault() {} }); window.destroyed = true; window.emit('closed'); windows.delete(window.id);
      }
      return;
    }
    const handler = handlers.get(message.channel);
    if (!handler) throw new Error(`Unsupported launcher command: ${message.channel}`);
    const sender = windows.get(1)?.webContents;
    const result = await handler({ sender, senderFrame: { url: 'tauri://localhost' } }, ...(message.args || []));
    send({ type: 'reply', id: message.id, result: result ?? null });
  } catch (error) { send({ type: 'reply', id: message?.id, error: error.message }); }
});
input.on('close', () => process.exit(0));
process.on('uncaughtException', error => {
  fs.appendFileSync(diagnosticPath, `${error.stack}\n`);
  console.error(error.stack); process.exit(1);
});
send({ type: 'ready', channels: [...handlers.keys()] });
