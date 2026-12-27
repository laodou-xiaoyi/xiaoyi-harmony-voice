param(
  [ValidateSet("auto", "harmony", "android")]
  [string]$Device = "auto",
  [int]$VoicePort = 0
)

$ErrorActionPreference = "Stop"
$tools = Join-Path $PSScriptRoot "tools"
$hdc = if ($env:HDC_EXE) { $env:HDC_EXE } else { Join-Path $tools "hdc.exe" }
$adb = if ($env:ADB_EXE) { $env:ADB_EXE } else { Join-Path $tools "adb.exe" }
. (Join-Path $PSScriptRoot "device_tools.ps1")

if ($VoicePort -le 0) {
  $cfgPath = Join-Path (Split-Path -Parent $PSScriptRoot) "voice_bridge\bridge.config.local.json"
  if (Test-Path -LiteralPath $cfgPath) {
    try {
      $cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $cfgPath | ConvertFrom-Json
      if ($cfg.port) { $VoicePort = [int]$cfg.port }
    } catch {}
  }
}
if ($VoicePort -le 0) { $VoicePort = 17890 }

$hdcTargets = @()
if (Test-Path -LiteralPath $hdc) {
  $hdcList = Invoke-DeviceCommand -FilePath $hdc -Arguments @("list", "targets") -TimeoutMs 5000
  if ($hdcList.TimedOut) { throw "HDC timed out while listing targets." }
  if ($hdcList.StartFailed) { throw ("HDC failed to start: " + ($hdcList.Output -join " ")) }
  $hdcTargets = @($hdcList.Output | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch "Empty" })
}

$adbReady = @()
$adbUnauthorized = @()
if ($hdcTargets.Count -eq 0 -and (Test-Path -LiteralPath $adb)) {
  $adbList = Invoke-DeviceCommand -FilePath $adb -Arguments @("devices", "-l") -TimeoutMs 5000
  if ($adbList.TimedOut) { throw "ADB timed out while listing devices. Reconnect USB or restart ADB." }
  if ($adbList.StartFailed) { throw ("ADB failed to start: " + ($adbList.Output -join " ")) }
  foreach ($line in $adbList.Output) {
    if ($line -match "^([^\s]+)\s+device(?:\s|$)") { $adbReady += $Matches[1] }
    elseif ($line -match "^([^\s]+)\s+unauthorized(?:\s|$)") { $adbUnauthorized += $Matches[1] }
  }
}

if ($Device -eq "auto") {
  if ($hdcTargets.Count -gt 0 -and $adbReady.Count -gt 0) {
    throw "Both HarmonyOS and Android devices are connected. Connect only one phone."
  }
  if ($hdcTargets.Count -gt 0) { $Device = "harmony" }
  elseif ($adbReady.Count -gt 0) { $Device = "android" }
  elseif ($adbUnauthorized.Count -gt 0) { throw "Android device is unauthorized. Tap Allow on the phone USB debugging prompt." }
  else { throw "No authorized phone detected. Connect one phone by USB and enable HDC/ADB debugging." }
}

$ports = @(18080, 18081, $VoicePort) | Select-Object -Unique
if ($Device -eq "harmony") {
  if ($hdcTargets.Count -eq 0) { throw "No HarmonyOS target detected by HDC." }
  foreach ($port in $ports) {
    [void](Invoke-DeviceCommand -FilePath $hdc -Arguments @("fport", "rm", "tcp:$port", "tcp:$port") -TimeoutMs 5000)
    $restore = Invoke-DeviceCommand -FilePath $hdc -Arguments @("rport", "tcp:$port", "tcp:$port") -TimeoutMs 5000
    if ($restore.TimedOut) { throw "HDC rport timed out for tcp:$port" }
    if ($restore.StartFailed -or $restore.ExitCode -ne 0) { throw "HDC rport failed for tcp:$port" }
  }
  Write-Output ("HarmonyOS USB ports ready: " + ($ports -join ", "))
} else {
  if ($adbReady.Count -eq 0) {
    if ($adbUnauthorized.Count -gt 0) { throw "Android device is unauthorized. Tap Allow on the phone." }
    throw "No Android device detected by ADB."
  }
  $serial = $adbReady[0]
  foreach ($port in $ports) {
    $restore = Invoke-DeviceCommand -FilePath $adb -Arguments @("-s", $serial, "reverse", "tcp:$port", "tcp:$port") -TimeoutMs 5000
    if ($restore.TimedOut) { throw "ADB reverse timed out for tcp:$port" }
    if ($restore.StartFailed -or $restore.ExitCode -ne 0) { throw "ADB reverse failed for tcp:$port" }
  }
  Write-Output ("Android USB ports ready on " + $serial + ": " + ($ports -join ", "))
}
Write-Output "Voice bridge port: $VoicePort"
