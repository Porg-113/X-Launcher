param([switch]$Recover)
# Runs outside the install directory, under the user's normal PowerShell policy.
# This file is packaged with the application and launched under normal policy.
$ErrorActionPreference = 'Stop'
$journalFile = $env:X_LAUNCHER_UPDATE_JOURNAL
$directory = Split-Path -Parent $journalFile
$log = Join-Path $directory 'installation.log'
try { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) supervisor-started PID=$PID" } catch { }
$journal = Get-Content -Raw -LiteralPath $journalFile | ConvertFrom-Json
if ($journal.token -ne $env:X_LAUNCHER_UPDATE_TOKEN -or (-not $Recover -and $journal.status -ne 'prepared')) {
  try { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) supervisor-rejected token/status" } catch { }
  exit 1
}

function Write-State([string]$status, [string]$message) {
  $script:journal.status = $status
  $script:journal | Add-Member -Force NoteProperty message $message
  $temporary = "$journalFile.$PID.tmp"
  [IO.File]::WriteAllText($temporary, ($script:journal | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding $false))
  # Atomic replacement: never truncate the journal on a failed write.
  [IO.File]::Replace($temporary, $journalFile, [System.Management.Automation.Language.NullString]::Value)
  Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $status $message"
}

function Assert-Installer([string]$file, [string]$digest) {
  if (-not $digest -or $digest -notmatch '^[A-Za-z0-9+/]{86}==$') { throw 'Missing SHA-512 digest.' }
  $item = Get-Item -LiteralPath $file
  if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installer is not a regular file.' }
  $stream = [IO.File]::OpenRead($file)
  $hasher = [Security.Cryptography.SHA512]::Create()
  try { $actual = [Convert]::ToBase64String($hasher.ComputeHash($stream)) }
  finally { $stream.Dispose(); $hasher.Dispose() }
  if ($actual -cne $digest) { throw 'Installer SHA-512 mismatch.' }
  $expectedVersion = if ($file -eq $journal.installer) { $journal.targetVersion } else { $journal.currentVersion }
  $actualVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($file).ProductVersion
  if ($actualVersion -notin @($expectedVersion, "$expectedVersion.0")) { throw 'Installer version mismatch.' }
}

function Assert-AppStopped {
  # Fail closed if process inspection is unavailable. Include all processes from
  # the app directory, including Electron children and native helper processes.
  # Electron may take a moment to close its GPU/utility processes after the
  # main process exits, so allow them to finish before declaring the update stuck.
  $installDirectory = [IO.Path]::GetDirectoryName($journal.appExecutable).TrimEnd('\') + '\'
  $deadline = (Get-Date).AddSeconds(30)
  do {
    $running = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
      $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installDirectory, [StringComparison]::OrdinalIgnoreCase)
    })
    if (-not $running.Count) { return }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  throw "Application processes are still running after 30 seconds ($($running.Count)); no files were replaced. Close the launcher and try again."
}

function Assert-InstalledVersion([string]$expectedVersion) {
  $executable = [IO.Path]::GetFullPath($journal.appExecutable)
  if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) { throw "Installed launcher executable is missing: $executable" }
  $actualVersion = [Diagnostics.FileVersionInfo]::GetVersionInfo($executable).ProductVersion
  if ($actualVersion -notin @($expectedVersion, "$expectedVersion.0")) {
    throw "Installed launcher version mismatch at '$executable' (expected $expectedVersion, found $actualVersion)."
  }
}

function Invoke-Installer([string]$file, [string]$digest, [string]$expectedVersion) {
  Assert-AppStopped
  Assert-Installer $file $digest
  $installDirectory = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($journal.appExecutable))
  # No elevation, shell fallback, --force-run or arbitrary install directory.
  # NSIS /D must be the final argument. Pin the install location to the folder
  # from which this launcher was running, instead of trusting stale registry
  # state left by a prior/custom installation.
  $process = Start-Process -FilePath $file -ArgumentList @('/S', '--updated', "/D=$installDirectory") -WindowStyle Hidden -PassThru -Wait
  if ($process.ExitCode -ne 0) { throw "NSIS installation failed (exit $($process.ExitCode))." }
  # NSIS can exit successfully without replacing the application when its
  # registered install location differs from the running executable's path.
  # Never launch (or report healthy for) the stale executable in that case.
  Assert-InstalledVersion $expectedVersion
}

function Start-UpdatedLauncher {
  # Allow NSIS and the filesystem to finish releasing/replacing files before
  # Windows creates the new GUI process.
  Start-Sleep -Seconds 1
  if ($journal.restartHelper -and (Test-Path -LiteralPath $journal.restartHelper -PathType Leaf)) {
    & $journal.restartHelper $journal.appExecutable
    if ($LASTEXITCODE -ne 0) { throw "Rust restart helper failed (exit $LASTEXITCODE)." }
    return
  }
  # Compatibility for recovery journals created by older launcher versions.
  Start-Process -FilePath $journal.appExecutable -WindowStyle Normal | Out-Null
}

if ($Recover) {
  try {
    if (-not $journal.rollbackAvailable) { throw 'No previous installer available.' }
    Invoke-Installer (Join-Path $directory 'previous-installer.exe') $journal.previousSha512 $journal.currentVersion
    Write-State 'rolled-back' 'Previous version restored by recovery command.'
    Start-UpdatedLauncher
    exit 0
  } catch { Write-State 'recovery-required' $_.Exception.Message; exit 1 }
}

try {
  Assert-Installer $journal.installer $journal.sha512
  $parent = Get-Process -Id $journal.parentPid -ErrorAction Stop
  [IO.File]::WriteAllText((Join-Path $directory "$($journal.token).ready"), 'ready')
  if (-not $parent.WaitForExit(60000)) { throw 'Launcher did not exit; update cancelled.' }
  Assert-AppStopped
  Write-State 'installing' 'Launcher exited; starting NSIS installer.'
  try {
    Invoke-Installer $journal.installer $journal.sha512 $journal.targetVersion
    Write-State 'awaiting-health' 'NSIS completed; waiting for the ready screen.'
    Start-UpdatedLauncher
    $deadline = (Get-Date).AddSeconds(90)
    do {
      Start-Sleep -Milliseconds 500
      $state = Get-Content -Raw -LiteralPath $journalFile | ConvertFrom-Json
      if ($state.status -eq 'healthy') { exit 0 }
    } while ((Get-Date) -lt $deadline)
    throw 'Updated launcher did not confirm its ready screen within 90 seconds.'
  } catch {
    $failure = $_.Exception.Message
    Write-State 'recovery-required' $failure
    # Never replace a still-running target. A live but unhealthy app requires
    # manual closure followed by the verified recovery command.
    Assert-AppStopped
    if (-not $journal.rollbackAvailable) { throw 'No previous installer is available. Reinstall the launcher.' }
    Invoke-Installer (Join-Path $directory 'previous-installer.exe') $journal.previousSha512 $journal.currentVersion
    Write-State 'rolled-back' "Previous version restored after: $failure"
    Start-UpdatedLauncher
    exit 0
  }
} catch {
  Write-State 'recovery-required' $_.Exception.Message
  exit 1
}
