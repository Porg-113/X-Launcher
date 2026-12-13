param([string]$Directory = (Join-Path (Split-Path -Parent $PSScriptRoot) 'dist'), [switch]$ApplicationOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json
$installer = Join-Path $Directory "X-$($package.version).exe"
$application = Join-Path $Directory 'win-unpacked'
if (-not $ApplicationOnly -and -not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw "Installer missing: $installer" }
if (-not (Test-Path -LiteralPath $application -PathType Container)) { throw "Unpacked application missing: $application" }
$files = @(Get-ChildItem -LiteralPath $Directory -File | Where-Object { $_.Extension -eq '.exe' })
$metadataArgs = @((Join-Path $PSScriptRoot 'validate-release-metadata.js'), $Directory)
if ($ApplicationOnly) { $metadataArgs += '--application-only' }
& node @metadataArgs
if ($LASTEXITCODE -ne 0) { throw 'Release metadata validation failed.' }
Write-Output "Verified unsigned Windows artifacts and release manifest for $($files.Count) installer/portable executable(s)."
