$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$distDirectory = Join-Path $projectRoot 'dist'
$outputPath = Join-Path $distDirectory 'SHA256SUMS.txt'

if (-not (Test-Path -LiteralPath $distDirectory -PathType Container)) {
  throw "Release directory does not exist: $distDirectory"
}

$artifacts = Get-ChildItem -LiteralPath $distDirectory -File |
  Where-Object { $_.Name -ne 'SHA256SUMS.txt' -and ($_.Extension -in @('.exe', '.msi', '.msix', '.blockmap', '.yml', '.zip') -or $_.Name -eq 'prelaunch.json') } |
  Sort-Object Name

if (-not $artifacts) {
  throw "No release artifacts found in $distDirectory"
}

$lines = foreach ($artifact in $artifacts) {
  $hash = (Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  "$hash  $($artifact.Name)"
}

Set-Content -LiteralPath $outputPath -Value $lines -Encoding ascii
Write-Output "Wrote $($artifacts.Count) SHA-256 checksums to $outputPath"
