$ErrorActionPreference = "Continue"

$root = $PSScriptRoot
$repo = Split-Path -Parent $root
$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir "autostart.log"

function Write-AutoStartLog([string]$message) {
  $line = (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " " + $message
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
}

Write-AutoStartLog ("autostart begin user=" + [System.Security.Principal.WindowsIdentity]::GetCurrent().Name)

$voiceStart = Join-Path $repo "voice_bridge\start_voice_bridge.ps1"
if (Test-Path -LiteralPath $voiceStart) {
  try {
    $voiceOutput = & $voiceStart 2>&1
    Write-AutoStartLog ("voice bridge start attempted: " + (($voiceOutput | ForEach-Object { [string]$_ }) -join " | "))
  } catch {
    Write-AutoStartLog ("voice bridge start failed: " + $_.Exception.Message)
  }
} else {
  Write-AutoStartLog "voice bridge start script missing"
}

$bridgeStart = Join-Path $root "start_bridge.ps1"
if (Test-Path -LiteralPath $bridgeStart) {
  try {
    $bridgeOutput = & $bridgeStart -Device auto 2>&1
    Write-AutoStartLog ("audio bridge start attempted: " + (($bridgeOutput | ForEach-Object { [string]$_ }) -join " | "))
  } catch {
    # 手机未连接时继续保留语音桥和端口守护；以后接入手机会自动补反向端口。
    Write-AutoStartLog ("audio bridge skipped until a phone is available: " + $_.Exception.Message)
  }
}

$watchdog = Join-Path $root "port_watchdog.ps1"
$watchdogPid = Join-Path $root "port_watchdog.pid"
$existingWatch = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -eq "powershell.exe" -and $_.CommandLine -like "*port_watchdog.ps1*"
} | Select-Object -First 1
if ($existingWatch) {
  Set-Content -LiteralPath $watchdogPid -Value $existingWatch.ProcessId -Encoding ASCII
  Write-AutoStartLog ("port watchdog already running PID=" + $existingWatch.ProcessId)
} elseif (Test-Path -LiteralPath $watchdog) {
  $watch = Start-Process -FilePath "powershell.exe" `
    -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $watchdog) `
    -WindowStyle Hidden -PassThru
  Set-Content -LiteralPath $watchdogPid -Value $watch.Id -Encoding ASCII
  Write-AutoStartLog ("port watchdog started PID=" + $watch.Id)
} else {
  Write-AutoStartLog "port watchdog script missing"
}

Write-AutoStartLog "autostart finish"
Write-Output "Xiaoyi autostart complete."
