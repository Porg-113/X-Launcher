'use strict';

// Fabric permits any number of numeric components and an empty prerelease.
// Build metadata does not affect ordering; a release follows its prereleases.
module.exports = function compareFabricVersions(left, right) {
  const parse = value => {
    const text = String(value || '').trim().replace(/^[v=]+/iu, '').split('+')[0];
    const match = text.match(/^(\d+(?:\.\d+)*)(?:-(.*))?$/u);
    return match ? { text, numbers: match[1].split('.').map(BigInt),
      prerelease: match[2] === undefined ? null : match[2].split('.') } : { text };
  };
  const a = parse(left), b = parse(right);
  if (!a.numbers || !b.numbers) return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
  for (let i = 0; i < Math.max(a.numbers.length, b.numbers.length); i++) {
    const x = a.numbers[i] || 0n, y = b.numbers[i] || 0n;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (a.prerelease === null || b.prerelease === null) {
    return a.prerelease === b.prerelease ? 0 : a.prerelease === null ? 1 : -1;
  }
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
    const x = a.prerelease[i], y = b.prerelease[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === '' || y === '') return x === '' ? -1 : 1;
    const nx = /^\d+$/u.test(x), ny = /^\d+$/u.test(y);
    if (nx && ny) return BigInt(x) < BigInt(y) ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
};
