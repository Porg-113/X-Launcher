'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { randomUUID } = require('node:crypto');

function createBackgroundTasks({ now = Date.now } = {}) {
  const context = new AsyncLocalStorage();
  const tasks = new Map();
  const listeners = new Set();
  let revision = 0;
  const list = () => {
    for (const [id, task] of tasks) {
      if (task.state !== 'running' && now() - task.updatedAt > 15000) tasks.delete(id);
    }
    return [...tasks.values()].map(task => ({ ...task }));
  };
  const publish = (task, changes) => {
    Object.assign(task, changes, { revision: ++revision, updatedAt: now() });
    tasks.set(task.id, task);
    list();
    for (const listener of listeners) {
      try { listener({ ...task }); } catch { /* A closed window must not interrupt work. */ }
    }
  };
  const report = (percent, detail = '', downloadEnd) => {
    const scope = context.getStore();
    if (!scope || scope.task.state !== 'running') return;
    const progress = Math.max(scope.task.progress, Math.min(99, Math.max(0, Number(percent) || 0)));
    if (Number.isFinite(downloadEnd)) {
      scope.start = progress;
      scope.end = Math.max(progress, Math.min(99, downloadEnd));
      scope.downloads.clear();
    }
    if (progress !== scope.task.progress || detail !== scope.task.detail) publish(scope.task, { progress, detail });
  };
  return {
    list,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    report,
    phaseProgress(percent) {
      const scope = context.getStore();
      if (scope) report(Math.floor(scope.start + (scope.end - scope.start) * Math.min(100, Math.max(0, Number(percent) || 0)) / 100), scope.task.detail);
    },
    downloadProgress(file, received, total) {
      const scope = context.getStore();
      if (!scope || scope.task.state !== 'running' || !(total > 0)) return;
      scope.downloads.set(file, { received: Math.min(total, received), total });
      let done = 0, size = 0;
      for (const download of scope.downloads.values()) { done += download.received; size += download.total; }
      report(Math.floor(scope.start + (scope.end - scope.start) * done / size), scope.task.detail === 'Vorbereiten…' ? 'Dateien herunterladen…' : scope.task.detail);
    },
    async run(title, worker) {
      const task = { id: randomUUID(), title: String(title), detail: 'Vorbereiten…', progress: 0, state: 'running' };
      publish(task, {});
      return context.run({ task, start: 5, end: 90, downloads: new Map() }, async () => {
        try {
          const result = await worker();
          if (result?.canceled) publish(task, { state: 'cancelled', detail: 'Abgebrochen' });
          else if (result?.success === false) publish(task, { state: 'error', detail: result.error || 'Vorgang fehlgeschlagen.' });
          else publish(task, { state: 'finished', progress: 100, detail: result?.warning || 'Fertig' });
          return result;
        } catch (error) {
          publish(task, { state: 'error', detail: error.message || String(error) });
          throw error;
        }
      });
    }
  };
}

module.exports = { createBackgroundTasks, backgroundTasks: createBackgroundTasks() };
