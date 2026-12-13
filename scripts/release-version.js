'use strict';

function assertReleaseVersion(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/u.test(version)) {
    throw new Error(`Ungültige Release-Version ${JSON.stringify(version)} in package.json. Erwartet wird eine numerische Version wie "1.5.4" ohne Leerzeichen.`);
  }
  return version;
}

module.exports = { assertReleaseVersion };
