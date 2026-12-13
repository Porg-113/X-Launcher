'use strict';

const VALID_STATES = new Set([
  'not_installed',
  'downloading',
  'verifying',
  'installed',
  'removing',
  'error'
]);

function normalizePart(value, fallback = '') {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized || fallback;
}

function createContentKey(descriptor = {}) {
  return [
    normalizePart(descriptor.source, 'local'),
    normalizePart(descriptor.projectType, 'mod'),
    normalizePart(descriptor.contextKey, 'global'),
    normalizePart(descriptor.projectId, 'unknown'),
    normalizePart(descriptor.fileId, 'pending')
  ].join(':');
}

function createContentOperationStore(options = {}) {
  const logger = options.logger || console;
  const states = new Map();
  const activeOperations = new Map();
  const listeners = new Set();
  let revision = 0;

  const publish = (key, state, details = {}) => {
    if (!VALID_STATES.has(state)) throw new Error(`Invalid content operation state: ${state}`);
    revision += 1;
    const previous = states.get(key) || {};
    const next = {
      ...previous,
      ...details,
      key,
      state,
      revision,
      updatedAt: new Date().toISOString()
    };
    states.set(key, next);
    for (const listener of listeners) {
      try {
        listener({ ...next });
      } catch (error) {
        logger.warn?.('[content-status] Listener failed', { message: error?.message || String(error) });
      }
    }
    logger.info?.('[content-status] Status updated', {
      key,
      state,
      projectId: next.projectId || '',
      projectType: next.projectType || '',
      contextKey: next.contextKey || '',
      error: next.error || ''
    });
    return next;
  };

  const describe = (descriptor = {}) => ({
    source: normalizePart(descriptor.source, 'local'),
    projectType: normalizePart(descriptor.projectType, 'mod'),
    contextKey: normalizePart(descriptor.contextKey, 'global'),
    projectId: String(descriptor.projectId || '').trim(),
    fileId: String(descriptor.fileId || '').trim(),
    title: String(descriptor.title || descriptor.projectId || '').trim()
  });

  const run = (kind, descriptor, worker, verify) => {
    const normalized = describe(descriptor);
    const key = createContentKey(normalized);
    const existing = activeOperations.get(key);
    if (existing) return existing;

    const promise = (async () => {
      publish(key, kind === 'remove' ? 'removing' : 'downloading', {
        ...normalized,
        error: '',
        retryable: false
      });
      try {
        const result = await worker();
        if (!result || result.success === false) {
          throw new Error(result?.error || `${normalized.title || normalized.projectId} konnte nicht verarbeitet werden.`);
        }
        if (kind === 'remove') {
          const verification = typeof verify === 'function' ? await verify(result, normalized) : { ok: true };
          if (verification === false || verification?.ok === false) {
            throw new Error(verification?.error || `${normalized.title || normalized.projectId} wurde nach dem Entfernen weiterhin gefunden.`);
          }
          publish(key, 'not_installed', { ...normalized, error: '', retryable: false });
          return result;
        }

        publish(key, 'verifying', { ...normalized, error: '', retryable: false });
        const verification = typeof verify === 'function' ? await verify(result, normalized) : { ok: true };
        if (verification === false || verification?.ok === false) {
          throw new Error(verification?.error || `${normalized.title || normalized.projectId} wurde nach der Installation nicht gefunden.`);
        }
        publish(key, 'installed', {
          ...normalized,
          fileId: String(verification?.fileId || normalized.fileId || '').trim(),
          path: String(verification?.path || result.path || '').trim(),
          error: '',
          retryable: false
        });
        return result;
      } catch (error) {
        publish(key, 'error', {
          ...normalized,
          error: error?.message || String(error),
          retryable: true
        });
        if (error && typeof error === 'object' && !error.contentOperationResult) {
          error.contentOperationResult = { success: false, error: error.message || String(error) };
        }
        throw error;
      } finally {
        activeOperations.delete(key);
      }
    })();

    activeOperations.set(key, promise);
    return promise;
  };

  return {
    createKey: createContentKey,
    install: (descriptor, worker, verify) => run('install', descriptor, worker, verify),
    remove: (descriptor, worker, verify) => run('remove', descriptor, worker, verify),
    get(key) {
      const value = states.get(String(key || ''));
      return value ? { ...value } : null;
    },
    list() {
      return [...states.values()].map((entry) => ({ ...entry }));
    },
    find(descriptor = {}) {
      const normalized = describe(descriptor);
      const exact = states.get(createContentKey(normalized));
      if (exact) return { ...exact };
      const matches = [...states.values()].filter((entry) => (
        entry.source === normalized.source
        && entry.projectType === normalized.projectType
        && entry.contextKey === normalized.contextKey
        && entry.projectId === normalized.projectId
      ));
      const latest = matches.sort((left, right) => Number(right.revision || 0) - Number(left.revision || 0))[0];
      return latest ? { ...latest } : null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setInstalled(descriptor, details = {}) {
      const normalized = describe(descriptor);
      const key = createContentKey(normalized);
      const previous = states.get(key);
      const nextPath = String(details.path || previous?.path || '').trim();
      if (previous?.state === 'installed' && previous.path === nextPath && !previous.error) return { ...previous };
      return publish(key, 'installed', { ...normalized, ...details, path: nextPath, error: '' });
    },
    setNotInstalled(descriptor, details = {}) {
      const normalized = describe(descriptor);
      const key = createContentKey(normalized);
      if (activeOperations.has(key)) return states.get(key) || null;
      return publish(key, 'not_installed', { ...normalized, ...details, error: '' });
    },
    hasActiveOperation(descriptor) {
      return activeOperations.has(createContentKey(describe(descriptor)));
    }
  };
}

module.exports = {
  VALID_STATES,
  createContentKey,
  createContentOperationStore
};
