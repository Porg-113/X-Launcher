'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { sha512 } = require('../src/core/windows-security');
const script = path.resolve(__dirname, '../src/core/update-supervisor.ps1');
const windows = { skip: process.platform !== 'win32' };

test('update supervisor verifies unsigned installers by checksum and version', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /function Assert-Installer[\s\S]*?SHA-512 mismatch/);
  assert.match(source, /Installer version mismatch/);
  assert.match(source, /function Assert-InstalledVersion[\s\S]*?GetVersionInfo\(\$executable\)\.ProductVersion/);
  assert.match(source, /Invoke-Installer \$journal\.installer \$journal\.sha512 \$journal\.targetVersion/);
  assert.match(source, /Invoke-Installer \(Join-Path \$directory 'previous-installer\.exe'\) \$journal\.previousSha512 \$journal\.currentVersion/);
  assert.match(source, /Start-Sleep -Seconds 1[\s\S]*?restartHelper \$journal\.appExecutable/);
  assert.match(source, /ArgumentList @\('\/S', '--updated', "\/D=\$installDirectory"\)/);
  assert.doesNotMatch(source, /Get-AuthenticodeSignature|Authenticode|publisher/i);
});

// Fault injection replaces Windows process/signature boundaries in a temporary
// copy. The production supervisor's installation/recovery control flow runs in
// PowerShell; no installer or application process is launched by these tests.
for (const scenario of ['success', 'install-failure', 'target-version-not-installed', 'rollback-failure', 'app-running', 'exit-timeout']) {
  test(`supervisor process boundary simulation: ${scenario}`, windows, t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'x-supervisor-flow-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const journalFile = path.join(directory, 'journal.json');
    const installer = path.join(directory, 'new.exe');
    const previous = path.join(directory, 'previous-installer.exe');
    fs.writeFileSync(journalFile, JSON.stringify({ status: 'prepared', token: 'test', parentPid: 123, currentVersion: '1.0', targetVersion: '2.0',
      installer, sha512: 'hash', previousSha512: 'oldhash', rollbackAvailable: true, appExecutable: path.join(directory, 'app/X Launcher.exe') }));
    const mocks = `
$script:installs = 0
function Assert-Installer([string]$file, [string]$digest) { }
function Assert-InstalledVersion([string]$expectedVersion) { if ($env:X_TEST_SCENARIO -eq 'target-version-not-installed' -and $expectedVersion -eq '2.0') { throw 'Installed launcher version mismatch.' } }
function Assert-AppStopped { if ($env:X_TEST_SCENARIO -eq 'app-running') { throw 'Application processes are still running.' } }
function Get-Process { $p = New-Object PSObject; $p | Add-Member ScriptMethod WaitForExit { param($ms) return ($env:X_TEST_SCENARIO -ne 'exit-timeout') }; return $p }
function Get-CimInstance { if ($env:X_TEST_SCENARIO -eq 'app-running') { return [PSCustomObject]@{ExecutablePath=$journal.appExecutable} } }
function Start-Sleep { }
function Start-Process {
  param($FilePath, $ArgumentList, [switch]$PassThru, [switch]$Wait, $WindowStyle)
  [PSCustomObject]@{ FilePath=$FilePath; Arguments=@($ArgumentList); Wait=[bool]$Wait; WindowStyle=$WindowStyle } | ConvertTo-Json -Compress | Add-Content -LiteralPath (Join-Path $directory 'processes.jsonl')
  if ($Wait) {
    $script:installs++
    Add-Content -LiteralPath (Join-Path $directory 'executed.txt') -Value $FilePath
    if ($env:X_TEST_SCENARIO -eq 'rollback-failure' -or ($script:installs -eq 1 -and $env:X_TEST_SCENARIO -eq 'install-failure')) { return [PSCustomObject]@{ExitCode=2} }
    return [PSCustomObject]@{ExitCode=0}
  }
  if ($script:journal.status -eq 'awaiting-health') { Write-State 'healthy' 'Fixture ready screen' }
}
`;
    const fixture = path.join(directory, 'supervisor-fixture.ps1');
    fs.writeFileSync(fixture, fs.readFileSync(script, 'utf8').replace('if ($Recover) {', `${mocks}\nif ($Recover) {`));
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', fixture], {
      windowsHide: true, encoding: 'utf8', timeout: 15000,
      env: { ...process.env, X_TEST_SCENARIO: scenario, X_LAUNCHER_UPDATE_JOURNAL: journalFile, X_LAUNCHER_UPDATE_TOKEN: 'test' }
    });
    const state = JSON.parse(fs.readFileSync(journalFile));
    const callsFile = path.join(directory, 'executed.txt');
    const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split(/\r?\n/u) : [];
    const processLog = path.join(directory, 'processes.jsonl');
    const launches = fs.existsSync(processLog) ? fs.readFileSync(processLog, 'utf8').trim().split(/\r?\n/u).map(line => JSON.parse(line.replace(/^\uFEFF/u, ''))) : [];
    for (const launch of launches) {
      if (launch.Wait) {
        assert.deepEqual(launch.Arguments, ['/S', '--updated', `/D=${path.dirname(path.join(directory, 'app/X Launcher.exe'))}`]);
        assert.equal(launch.WindowStyle, 'Hidden');
      } else {
        assert.equal(launch.FilePath, path.join(directory, 'app/X Launcher.exe'));
        assert.equal(launch.WindowStyle, 'Normal');
      }
    }
    if (scenario === 'success') {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(state.status, 'healthy');
      assert.deepEqual(calls, [installer]);
      assert.deepEqual(launches.map(launch => launch.Wait), [true, false], 'install must finish before the visible launcher starts');
    } else if (scenario === 'install-failure' || scenario === 'target-version-not-installed') {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(state.status, 'rolled-back');
      assert.deepEqual(calls, [installer, previous]);
      assert.deepEqual(launches.map(launch => launch.Wait), [true, true, false], 'recovery must finish before the visible launcher starts');
    } else {
      assert.equal(result.status, 1, result.stderr);
      assert.equal(state.status, 'recovery-required');
      assert.equal(calls.length, scenario === 'rollback-failure' ? 2 : 0);
    }
  });
}
