'use strict';
// Preserve Windows user-scoped encryption and decrypt existing Electron values.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
function dpapi(bytes, decrypt) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = `Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $result=[Security.Cryptography.ProtectedData]::${decrypt ? 'Unprotect' : 'Protect'}($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($result))`;
  return Buffer.from(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    input: bytes.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 10000
  }).trim(), 'base64');
}
let legacyKey;
module.exports = {
  isEncryptionAvailable: () => process.platform === 'win32',
  encryptString: value => Buffer.concat([Buffer.from('dpapi:'), dpapi(Buffer.from(value, 'utf8'), false)]),
  decryptString(value) {
    const data = Buffer.from(value);
    if (data.subarray(0, 6).toString() === 'dpapi:') return dpapi(data.subarray(6), true).toString('utf8');
    if (data.subarray(0, 3).toString() !== 'v10') throw new Error('Unknown encrypted credential format');
    if (!legacyKey) {
      const state = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, 'x-launcher/Local State'), 'utf8'));
      const wrapped = Buffer.from(state.os_crypt.encrypted_key, 'base64');
      if (wrapped.subarray(0, 5).toString() !== 'DPAPI') throw new Error('Unknown Windows encryption key');
      legacyKey = dpapi(wrapped.subarray(5), true);
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', legacyKey, data.subarray(3, 15));
    decipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([decipher.update(data.subarray(15, -16)), decipher.final()]).toString('utf8');
  }
};
