'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');

function windowsErrorMessage(error) {
  const message = String(error?.message || error || '');
  if (/virus|malware|potentially unwanted|unerw|Viren|0x800700e1|\b225\b/iu.test(message)) {
    return 'Windows Security blocked this file. Check Windows Protection History for the detection name and keep security protection enabled.';
  }
  if (['EACCES', 'EPERM', 'EBUSY'].includes(error?.code) || /\b(?:EACCES|EPERM|EBUSY)\b/u.test(message)) {
    return 'Windows denied file access or the file is in use. Close Minecraft and other programs using it, then try again.';
  }
  return message;
}

function assertTrustedUpdateSource(config) {
  if (config.provider === 'github') {
    if (config.host && config.host !== 'github.com') throw new Error('Unknown GitHub update host.');
    if (config.protocol && config.protocol !== 'https') throw new Error('Updates require HTTPS.');
    if (config.owner !== 'Porg-113' || config.repo !== 'X-Launcher') throw new Error('Unknown GitHub update repository.');
  } else if (config.provider !== 'generic' || new URL(config.url).protocol !== 'https:') {
    throw new Error('The update source must be GitHub or an HTTPS source.');
  }
  return [];
}

function enforceUpdateHttps(session) {
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: new URL(details.url).protocol !== 'https:' });
  });
}

async function sha512(file) {
  const hash = crypto.createHash('sha512');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('base64');
}

async function verifyUpdateFile(file, info) {
  const expected = info?.files?.find(entry => /\.exe(?:$|\?)/iu.test(String(entry.url || '')))?.sha512 || info?.sha512;
  if (!expected || !/^[A-Za-z0-9+/]{86}==$/u.test(expected)) throw new Error('The update SHA-512 checksum is missing or invalid.');
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('The update is not a regular file.');
  if (await sha512(file) !== expected) throw new Error('The update SHA-512 checksum does not match.');
  return { sha512: expected };
}

module.exports = { windowsErrorMessage, assertTrustedUpdateSource, enforceUpdateHttps, verifyUpdateFile, sha512 };
