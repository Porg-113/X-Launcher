'use strict';

// Also used when an older or unavailable native helper is installed.
function fallbackPlan(nodes) {
  const disabled = {};
  const byPath = new Map(nodes.map(node => [node.path, node]));
  let changed;
  do {
    changed = false;
    for (const node of nodes) {
      if (Object.hasOwn(disabled, node.path)) continue;
      const reason = node.reason || ((node.requires || []).some(providers =>
        providers.every(provider => Object.hasOwn(disabled, provider)))
        ? 'A required mod is unavailable or incompatible.' : '');
      if (!reason) continue;
      disabled[node.path] = reason;
      changed = true;
    }
    if (changed) continue;
    for (const node of nodes) {
      if (Object.hasOwn(disabled, node.path)) continue;
      const conflict = (node.breaks || []).find(path => path !== node.path && byPath.has(path) && !Object.hasOwn(disabled, path));
      if (!conflict) continue;
      const other = byPath.get(conflict);
      const keepReporter = Number(Boolean(node.protected)) > Number(Boolean(other.protected))
        || (Boolean(node.protected) === Boolean(other.protected) && (node.priority || 0) > (other.priority || 0));
      const loser = keepReporter ? other : node;
      const winner = keepReporter ? node : other;
      disabled[loser.path] = `Incompatible with ${winner.label || 'another active mod'}.`;
      changed = true;
      break;
    }
  } while (changed);
  return { disabled, blocked: nodes.filter(node => node.protected && Object.hasOwn(disabled, node.path)).map(node => node.path) };
}

module.exports = { fallbackPlan };
