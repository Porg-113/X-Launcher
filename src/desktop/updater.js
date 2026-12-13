'use strict';
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
module.exports = ({ app, fetch: fetchImpl = globalThis.fetch }) => Object.assign(new EventEmitter(), {
  configOnDisk: { value: Promise.resolve({ provider: 'github', owner: 'Porg-113', repo: 'X-Launcher' }) },
  async checkForUpdates() {
    this.emit('checking-for-update');
    const response = await fetchImpl('https://api.github.com/repos/Porg-113/X-Launcher/releases/latest', { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Update check HTTP ${response.status}`);
    const release = await response.json();
    const metadata = release.assets?.find(asset => asset.name === 'tauri-update.json');
    if (!metadata) {
      this.emit('update-not-available', { version: app.getVersion() });
      return { updateInfo: { version: app.getVersion() } };
    }
    const trusted = raw => {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.hostname !== 'github.com' || !url.pathname.startsWith('/Porg-113/X-Launcher/releases/download/')) throw new Error('Unknown native update source');
      return url;
    };
    const dataResponse = await fetchImpl(trusted(metadata.browser_download_url), { signal: AbortSignal.timeout(10000) });
    if (!dataResponse.ok) throw new Error(`Update metadata HTTP ${dataResponse.status}`);
    const data = await dataResponse.json();
    if (!/^\d+\.\d+\.\d+$/.test(data.version) || !/^[A-Za-z0-9+/]{86}==$/.test(data.sha512)
      || data.file !== `X-Tauri-${data.version}.exe` || !Number.isSafeInteger(data.size) || data.size <= 0 || data.size > 2 * 1024 ** 3) throw new Error('Invalid native update metadata');
    const current = app.getVersion().split('.').map(Number), next = data.version.split('.').map(Number);
    const difference = next.map((part, i) => part - current[i]).find(value => value !== 0) || 0;
    if (difference <= 0) { this.emit('update-not-available', data); return { updateInfo: data }; }
    const asset = release.assets.find(asset => asset.name === data.file);
    const url = trusted(asset?.browser_download_url || 'https://invalid.local');
    const info = { version: data.version, releaseNotes: release.body || '', files: [{ url: url.href, sha512: data.sha512, size: data.size }] };
    this.emit('update-available', info);
    if (this.autoDownload) {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
      if (!response.ok) throw new Error(`Native installer HTTP ${response.status}`);
      const directory = path.join(app.getPath('userData'), 'native-updates');
      await fs.promises.mkdir(directory, { recursive: true });
      const file = path.join(directory, data.file), temporary = `${file}.tmp`;
      const stream = fs.createWriteStream(temporary);
      stream.on('error', () => {});
      const hash = crypto.createHash('sha512');
      let received = 0;
      try {
        for await (const chunk of response.body) {
          received += chunk.length;
          if (received > data.size) throw new Error('Native installer size mismatch');
          hash.update(chunk);
          if (!stream.write(chunk)) await once(stream, 'drain');
          this.emit('download-progress', { percent: received / data.size * 100, transferred: received, total: data.size });
        }
        const closed = once(stream, 'close'); stream.end(); await closed;
        if (received !== data.size || hash.digest('base64') !== data.sha512) throw new Error('Native installer checksum mismatch');
        await fs.promises.rename(temporary, file);
        this.installerPath = file;
        this.emit('update-downloaded', info);
      } catch (error) { stream.destroy(); await fs.promises.unlink(temporary).catch(() => {}); throw error; }
    }
    return { updateInfo: info };
  }
});
