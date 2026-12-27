param(
  [ValidateSet("auto", "harmony", "android")]
  [string]$Device = "auto",
  [int]$VoicePort = 0
)

$ErrorActionPreference = "Stop"
$tools = Join-Path $PSScriptRoot "tools"
$hdc = if ($env:HDC_EXE) { $env:HDC_EXE } else { Join-Path $tools "hdc.exe" }
$adb = if ($env:ADB_EXE) { $env:ADB_EXE } else { Join-Path $tools "adb.exe" }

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
  $env:PATH = (Split-Path -Parent $hdc) + ";" + $env:PATH
  $hdcTargets = @(& $hdc list targets 2>&1 | Where-Object { $_ -and $_ -notmatch "Empty" })
}

$adbReady = @()
$adbUnauthorized = @()
if (Test-Path -LiteralPath $adb) {
  $lines = @(& $adb devices 2>&1)
  foreach ($line in $lines) {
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
    & $hdc fport rm "tcp:$port" "tcp:$port" 2>$null | Out-Null
    & $hdc rport "tcp:$port" "tcp:$port" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "HDC rport failed for tcp:$port" }
  }
  Write-Output ("HarmonyOS USB ports ready: " + ($ports -join ", "))
} else {
  if ($adbReady.Count -eq 0) {
    if ($adbUnauthorized.Count -gt 0) { throw "Android device is unauthorized. Tap Allow on the phone." }
    throw "No Android device detected by ADB."
  }
  $serial = $adbReady[0]
  foreach ($port in $ports) {
    & $adb -s $serial reverse "tcp:$port" "tcp:$port" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "ADB reverse failed for tcp:$port" }
  }
  Write-Output ("Android USB ports ready on " + $serial + ": " + ($ports -join ", "))
}
Write-Output "Voice bridge port: $VoicePort"
