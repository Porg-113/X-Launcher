$ErrorActionPreference = 'Stop'
try {
  $projectRoot = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot)).TrimEnd('\')
  $target = [IO.Path]::GetFullPath((Join-Path $projectRoot 'dist')).TrimEnd('\')
  if ((Split-Path -Parent $target) -ne $projectRoot -or (Split-Path -Leaf $target) -ne 'dist') {
    throw 'Unsicherer Ausgabepfad. Bereinigung abgebrochen.'
  }
  if (Test-Path -LiteralPath $target) {
    $item = Get-Item -LiteralPath $target -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'dist muss ein normaler Ordner sein; Verknuepfungen werden nicht geloescht.'
    }
    $links = @(Get-ChildItem -LiteralPath $target -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint })
    if ($links.Count) { throw 'dist enthaelt Verknuepfungen. Bereinigung abgebrochen.' }
    Remove-Item -LiteralPath $target -Recurse -Force
  }
  New-Item -ItemType Directory -Path $target | Out-Null
  Write-Output 'dist wurde geleert.'
} catch {
  [Console]::Error.WriteLine("dist konnte nicht geleert werden: $($_.Exception.Message)")
  exit 1
}
