'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
let child, next = 0;
const pending = new Map();
function fail(error) {
  for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
  pending.clear(); child = null;
}
function idle() {
  if (pending.size || !child) return;
  child.unref(); child.stdin.unref?.(); child.stdout.unref?.(); child.stderr.unref?.();
}
async function request(command, payload, timeout = 30000) {
  if (process.env.X_LAUNCHER_DISABLE_NATIVE === '1') throw new Error('Native backend disabled');
  if (!child) {
    const executable = path.join(__dirname, '../../assets/native', process.platform === 'win32' ? 'x-file-loader.exe' : 'x-file-loader')
      .replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
    child = spawn(executable, ['--background-service'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.on('error', fail); child.on('exit', () => fail(new Error('Rust backend exited')));
    child.stdin.on('error', fail); child.stderr.resume();
    readline.createInterface({ input: child.stdout }).on('line', line => {
      try {
        const reply = JSON.parse(line), work = pending.get(reply.id);
        if (!work) return;
        pending.delete(reply.id); clearTimeout(work.timer);
        if (reply.error) work.reject(new Error(reply.error)); else work.resolve(reply.result);
        idle();
      } catch (error) { fail(error); }
    });
  }
  child.ref(); child.stdin.ref?.(); child.stdout.ref?.();
  return new Promise((resolve, reject) => {
    const id = ++next;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Rust request timed out')); idle(); }, timeout);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ id, command, payload }) + '\n');
  });
}
module.exports = { request, close() { child?.stdin.end(); } };
