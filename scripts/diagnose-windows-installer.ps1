param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$OutputFile,
  [int]$Days = 14
)
# Read-only diagnostics. Never removes Zone.Identifier, changes ACLs or security policy,
# restores quarantined files, or executes the installer being investigated.
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$resolved = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Installer)
$report = [ordered]@{
  collectedAt = (Get-Date).ToUniversalTime().ToString('o')
  installer = $resolved
  elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  exists = (Test-Path -LiteralPath $resolved -PathType Leaf)
  windowsVersion = [Environment]::OSVersion.Version.ToString()
  os64Bit = [Environment]::Is64BitOperatingSystem
  checks = [ordered]@{}
  antivirus = @()
  events = @()
  eventLogErrors = @()
}
if ($report.exists) {
  $file = Get-Item -LiteralPath $resolved
  $report.checks.length = $file.Length
  $report.checks.attributes = [string]$file.Attributes
  try { $report.checks.sha256 = (Get-FileHash -LiteralPath $resolved -Algorithm SHA256).Hash }
  catch { $report.checks.readError = $_.Exception.Message }
  try {
    $acl = Get-Acl -LiteralPath $resolved
    $report.checks.owner = $acl.Owner
    $report.checks.access = @($acl.Access | Select-Object @{n='identity';e={[string]$_.IdentityReference}},
      @{n='rights';e={[string]$_.FileSystemRights}}, @{n='type';e={[string]$_.AccessControlType}}, IsInherited)
  } catch { $report.checks.aclError = $_.Exception.Message }
  try {
    $signature = Get-AuthenticodeSignature -LiteralPath $resolved
    $report.checks.signature = [string]$signature.Status
  } catch { $report.checks.signatureError = $_.Exception.Message }
  # Omit source URLs: download URLs can contain temporary credentials.
  $zone = Get-Content -LiteralPath $resolved -Stream Zone.Identifier -ErrorAction SilentlyContinue
  $report.checks.zone = @($zone | Where-Object { $_ -match '^ZoneId=\d+$' })
}
$policy = Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue
$report.checks.smartAppControlPolicyState = $policy.VerifiedAndReputablePolicyState
try {
  $report.antivirus = @(Get-CimInstance -Namespace root/SecurityCenter2 -ClassName AntivirusProduct |
    Select-Object displayName, productState)
} catch { $report.checks.antivirusQueryError = $_.Exception.Message }
$name = [IO.Path]::GetFileName($resolved)
foreach ($log in @('Microsoft-Windows-CodeIntegrity/Operational',
    'Microsoft-Windows-AppLocker/EXE and DLL', 'Microsoft-Windows-Windows Defender/Operational')) {
  try {
    $query = @{ LogName = $log; StartTime = (Get-Date).AddDays(-$Days) }
    if ($log -like '*Defender*') { $query.Id = @(1116, 1117) }
    $events = @(Get-WinEvent -FilterHashtable $query -MaxEvents 1000 -ErrorAction Stop)
    foreach ($event in $events) {
      if ($event.Message -and $event.Message.IndexOf($name, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        # Keep structured path/rule data instead of Defender messages containing download URLs.
        $xml = [xml]$event.ToXml()
        $data = @($xml.Event.EventData.Data | Where-Object {
          $_.Name -match 'FileName|FilePath|ProcessName|PolicyName|Status|Threat Name|Action Name'
        } | ForEach-Object {
          [pscustomobject]@{ name = $_.Name; value = $_.'#text' }
        })
        $report.events += [pscustomobject]@{ log = $log; id = $event.Id;
          time = $event.TimeCreated.ToUniversalTime().ToString('o'); data = $data }
      }
    }
  } catch { $report.eventLogErrors += [pscustomobject]@{ log = $log; error = $_.Exception.Message } }
}
$json = $report | ConvertTo-Json -Depth 8
if ($OutputFile) { [IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile), $json) }
$json
