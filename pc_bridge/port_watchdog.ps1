$ErrorActionPreference = "Continue"
$root = $PSScriptRoot
$tools = Join-Path $root "tools"
$hdc = if ($env:HDC_EXE) { $env:HDC_EXE } else { Join-Path $tools "hdc.exe" }
$adb = if ($env:ADB_EXE) { $env:ADB_EXE } else { Join-Path $tools "adb.exe" }
$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir "port_watchdog.log"
. (Join-Path $root "device_tools.ps1")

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

$lastWarningAt = @{}
function Write-WatchWarning([string]$key, [string]$message) {
  $now = Get-Date
  if (-not $lastWarningAt.ContainsKey($key) -or ($now - $lastWarningAt[$key]).TotalSeconds -ge 60) {
    Write-WatchLog $message
    $lastWarningAt[$key] = $now
  }
}

Write-WatchLog ("watchdog started ports=" + ($ports -join ","))
while ($true) {
  try {
    $adbReady = @()
    $hdcReady = @()
    if (Test-Path -LiteralPath $hdc) {
      $hdcList = Invoke-DeviceCommand -FilePath $hdc -Arguments @("list", "targets") -TimeoutMs 4000
      if ($hdcList.TimedOut) {
        Write-WatchWarning "hdc-timeout" "hdc list targets timed out; process killed"
      } elseif ($hdcList.StartFailed) {
        Write-WatchWarning "hdc-start" ("hdc launch failed: " + ($hdcList.Output -join " "))
      } else {
        foreach ($line in $hdcList.Output) {
          $target = $line.Trim()
          if ($target -and $target -notmatch "Empty") { $hdcReady += $target }
        }
      }
    }

    if ($hdcReady.Count -eq 0 -and (Test-Path -LiteralPath $adb)) {
      $adbList = Invoke-DeviceCommand -FilePath $adb -Arguments @("devices") -TimeoutMs 4000
      if ($adbList.TimedOut) {
        Write-WatchWarning "adb-timeout" "adb devices timed out; process killed"
      } elseif ($adbList.StartFailed) {
        Write-WatchWarning "adb-start" ("adb launch failed: " + ($adbList.Output -join " "))
      } else {
        foreach ($line in $adbList.Output) {
          if ($line -match "^([^\s]+)\s+device(?:\s|$)") { $adbReady += $Matches[1] }
        }
      }
    }

    if ($hdcReady.Count -gt 0) {
      $currentResult = Invoke-DeviceCommand -FilePath $hdc -Arguments @("fport", "ls") -TimeoutMs 4000
      if ($currentResult.TimedOut) {
        Write-WatchWarning "hdc-fport-timeout" "hdc fport ls timed out; process killed"
      } elseif (-not $currentResult.StartFailed) {
        $current = ($currentResult.Output -join " ")
        foreach ($port in $ports) {
          $pattern = "tcp:$port\s+tcp:$port"
          if ($current -notmatch $pattern) {
            $restore = Invoke-DeviceCommand -FilePath $hdc -Arguments @("rport", "tcp:$port", "tcp:$port") -TimeoutMs 4000
            if ($restore.TimedOut) {
              Write-WatchWarning "hdc-rport-$port-timeout" "hdc rport tcp:$port timed out; process killed"
            } elseif (-not $restore.StartFailed -and $restore.ExitCode -eq 0) {
              Write-WatchLog ("hdc rport restored tcp:$port")
            }
          }
        }
      }
    } elseif ($adbReady.Count -gt 0) {
      $serial = $adbReady[0]
      $currentResult = Invoke-DeviceCommand -FilePath $adb -Arguments @("-s", $serial, "reverse", "--list") -TimeoutMs 4000
      if ($currentResult.TimedOut) {
        Write-WatchWarning "adb-reverse-list-timeout" "adb reverse --list timed out; process killed"
      } elseif (-not $currentResult.StartFailed) {
        $current = ($currentResult.Output -join " ")
        foreach ($port in $ports) {
          $pattern = "tcp:$port\s+tcp:$port"
          if ($current -notmatch $pattern) {
            $restore = Invoke-DeviceCommand -FilePath $adb -Arguments @("-s", $serial, "reverse", "tcp:$port", "tcp:$port") -TimeoutMs 4000
            if ($restore.TimedOut) {
              Write-WatchWarning "adb-reverse-$port-timeout" "adb reverse tcp:$port timed out; process killed"
            } elseif (-not $restore.StartFailed -and $restore.ExitCode -eq 0) {
              Write-WatchLog ("adb reverse restored tcp:$port on " + $serial)
            }
          }
        }
      }
    }
  } catch {
    Write-WatchLog ("watchdog error: " + ($_.Exception.Message))
  }
  Start-Sleep -Seconds 4
}
