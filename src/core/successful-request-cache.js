'use strict';

module.exports = function createSuccessfulRequestCache({ ttl = 300000, maxEntries = 32 } = {}) {
  const completed = new Map(), pending = new Map();
  return {
    run(key, task) {
      const cached = completed.get(key);
      if (cached && cached.until > Date.now()) return Promise.resolve(cached.value);
      if (pending.has(key)) return pending.get(key);
      const request = Promise.resolve().then(task).then(value => {
        completed.delete(key);
        completed.set(key, { value, until: Date.now() + ttl });
        while (completed.size > maxEntries) completed.delete(completed.keys().next().value);
        return value;
      }).finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    }
  };
};
