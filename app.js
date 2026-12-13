'use strict';

(() => {
  const baseUrl = new URL('app.parts/', document.currentScript.src);
  const parts = ["part-01.jsfrag","part-02.jsfrag","part-03.jsfrag","part-04.jsfrag"];
  const loadPart = (name) => new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('GET', new URL(name, baseUrl).href, true);
    request.onload = () => {
      if (request.status !== 0 && (request.status < 200 || request.status >= 300)) {
        reject(new Error(`Could not load ${name}: HTTP ${request.status}`));
        return;
      }
      resolve(request.responseText);
    };
    request.onerror = () => reject(new Error(`Could not load ${name}`));
    request.send();
  });

  const loadSources = window.electronAPI?.rendererBundleAvailable
    ? loadPart('../app.bundle.js').then((source) => [source]).catch(() => Promise.all(parts.map(loadPart)))
    : Promise.all(parts.map(loadPart));
  loadSources
    .then((sources) => Function(sources.join('') + '\n//# sourceURL=x-client-renderer.bundle.js')())
    .catch((error) => {
      console.error('Launcher renderer failed to load:', error);
      const loadingText = document.getElementById('loading-text');
      if (loadingText) loadingText.textContent = 'Launcher-Skripte konnten nicht geladen werden.';
      const message = document.createElement('p');
      message.textContent = 'Launcher-Skripte konnten nicht geladen werden. Bitte starte die App erneut.';
      message.setAttribute('role', 'alert');
      message.style.cssText = 'margin:64px 32px;color:#ffffff';
      document.body.appendChild(message);
      const presentation = window.electronAPI?.notifyRendererReady?.();
      presentation?.catch((presentationError) => console.error('Window presentation failed:', presentationError));
    });
})();
