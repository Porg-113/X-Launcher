'use strict';

function isBundledModSelected(mod, context = {}) {
  if (context.loader === 'vanilla') return false;
  if (context.type !== 'pack') return true;
  return Boolean(mod.profileOption && context[mod.profileOption]);
}

module.exports = { isBundledModSelected };
