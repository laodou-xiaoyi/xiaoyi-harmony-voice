$ErrorActionPreference = "Continue"
$root = $PSScriptRoot
$tools = Join-Path $root "tools"
$hdc = if ($env:HDC_EXE) { $env:HDC_EXE } else { Join-Path $tools "hdc.exe" }
$adb = if ($env:ADB_EXE) { $env:ADB_EXE } else { Join-Path $tools "adb.exe" }
$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir "port_watchdog.log"

$voicePort = 17890
$cfgPath = Join-Path (Split-Path -Parent $root) "voice_bridge\bridge.config.local.json"
if (Test-Path -LiteralPath $cfgPath) {
  try {
    $cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $cfgPath | ConvertFrom-Json
    if ($cfg.port) { $voicePort = [int]$cfg.port }
  } catch {}
}
$ports = @(18080, 18081, $voicePort) | Select-Object -Unique

function Write-WatchLog([string]$message) {
  $line = (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " " + $message
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}

Write-WatchLog ("watchdog started ports=" + ($ports -join ","))
while ($true) {
  try {
    $adbReady = @()
    $hdcReady = @()
    if (Test-Path -LiteralPath $adb) {
      $lines = @(& $adb devices 2>&1)
      foreach ($line in $lines) {
        if ($line -match "^([^\s]+)\s+device(?:\s|$)") { $adbReady += $Matches[1] }
      }
    }
    if (Test-Path -LiteralPath $hdc) {
      $env:PATH = (Split-Path -Parent $hdc) + ";" + $env:PATH
      $hdcReady = @(& $hdc list targets 2>&1 | Where-Object { $_ -and $_ -notmatch "Empty" })
    }

    if ($adbReady.Count -gt 0 -and $hdcReady.Count -eq 0) {
      $serial = $adbReady[0]
      $current = (@(& $adb -s $serial reverse --list 2>&1) -join " ")
      foreach ($port in $ports) {
        $pattern = "tcp:$port\s+tcp:$port"
        if ($current -notmatch $pattern) {
          & $adb -s $serial reverse "tcp:$port" "tcp:$port" | Out-Null
          if ($LASTEXITCODE -eq 0) { Write-WatchLog ("adb reverse restored tcp:$port on " + $serial) }
        }
      }
    } elseif ($hdcReady.Count -gt 0 -and $adbReady.Count -eq 0) {
      $current = (@(& $hdc fport ls 2>&1) -join " ")
      foreach ($port in $ports) {
        $pattern = "tcp:$port\s+tcp:$port"
        if ($current -notmatch $pattern) {
          & $hdc rport "tcp:$port" "tcp:$port" | Out-Null
          if ($LASTEXITCODE -eq 0) { Write-WatchLog ("hdc rport restored tcp:$port") }
        }
      }
    }
  } catch {
    Write-WatchLog ("watchdog error: " + ($_.Exception.Message))
  }
  Start-Sleep -Seconds 4
}
