$ErrorActionPreference = "Continue"
& (Join-Path $PSScriptRoot "stop_bridge.ps1")
$watchdogPid = Join-Path $PSScriptRoot "port_watchdog.pid"
if (Test-Path -LiteralPath $watchdogPid) {
  $pidText = (Get-Content -LiteralPath $watchdogPid | Select-Object -First 1)
  if ($pidText -match "^\d+$") { Stop-Process -Id ([int]$pidText) -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $watchdogPid -Force -ErrorAction SilentlyContinue
}
$staleWatch = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -eq "powershell.exe" -and $_.CommandLine -like "*port_watchdog.ps1*"
}
foreach ($proc in $staleWatch) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
$voiceStop = Join-Path (Split-Path -Parent $PSScriptRoot) "voice_bridge\stop_voice_bridge.ps1"
if (Test-Path -LiteralPath $voiceStop) { & $voiceStop }
Write-Output "All PC bridges stopped."
