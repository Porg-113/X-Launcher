'use strict';

(() => {
  const listeners = new Map();
  const ready = window.__TAURI__.event.listen('backend-event', ({ payload }) => {
    for (const callback of listeners.get(payload.channel) || []) callback({}, ...(payload.args || []));
  });
  window.__xTauriBridge = {
    contextBridge: { exposeInMainWorld(name, value) { window[name] = value; } },
    ipcRenderer: {
      async invoke(channel, ...args) {
        await ready;
        return window.__TAURI__.core.invoke('launcher_invoke', { channel, args });
      },
      on(channel, callback) {
        if (!listeners.has(channel)) listeners.set(channel, new Set());
        listeners.get(channel).add(callback);
        return () => listeners.get(channel)?.delete(callback);
      }
    },
    webUtils: { getPathForFile: file => file.path || '' }
  };
  window.__xTauriBridge.ipcRenderer.on('desktop-choice', (_event, { id, options }) => {
    const dialog = document.createElement('dialog');
    dialog.style.cssText = 'background:#17191e;color:#eee;border:1px solid #555;border-radius:12px;padding:24px;max-width:520px';
    const title = document.createElement('h3'), message = document.createElement('p');
    title.textContent = options.title || 'X Launcher'; message.textContent = options.message || '';
    dialog.append(title, message);
    let completed = false;
    const finish = response => {
      if (completed) return;
      completed = true; dialog.close(); dialog.remove();
      void window.__TAURI__.core.invoke('launcher_invoke', { channel: 'desktop-choice-response', args: [id, response] });
    };
    options.buttons.forEach((label, index) => {
      const button = document.createElement('button'); button.className = 'btn btn-secondary';
      button.style.margin = '4px'; button.textContent = label; button.onclick = () => finish(index);
      dialog.appendChild(button);
    });
    dialog.oncancel = event => { event.preventDefault(); finish(options.cancelId ?? options.buttons.length - 1); };
    document.body.appendChild(dialog); dialog.showModal();
  });
  window.__TAURI__.webviewWindow.getCurrentWebviewWindow().onDragDropEvent(({ payload }) => {
    if (payload.type !== 'drop' || !payload.paths?.length) return;
    if (window.launcher?.activeSectionId !== 'mods') return;
    const zone = document.getElementById('mods-drop-zone');
    if (!zone) return;
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: {
      files: payload.paths.map(path => ({ path, name: path.split(/[\\/]/).pop() })), types: ['Files']
    } });
    // Reuse the original handler, including resource packs and shader checks.
    zone.dispatchEvent(drop);
  });
  document.addEventListener('click', async event => {
    const input = event.target?.closest?.('#hosting-plugin-upload-input');
    if (!input) return;
    event.preventDefault();
    const result = await window.__TAURI__.core.invoke('launcher_invoke', { channel: 'desktop-choose-files', args: [{
      properties: ['openFile', 'multiSelections'], filters: [{ name: 'Minecraft mods', extensions: ['jar'] }]
    }] });
    if (result.filePaths?.length) await window.launcher.importHostedServerMods({ target: {
      files: result.filePaths.map(path => ({ path, name: path.split(/[\\/]/).pop() }))
    } });
  }, true);
})();
