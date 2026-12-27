param(
  [ValidateSet("auto", "harmony", "android")]
  [string]$Device = "auto"
)

$ErrorActionPreference = "Stop"
$voiceStart = Join-Path (Split-Path -Parent $PSScriptRoot) "voice_bridge\start_voice_bridge.ps1"
if (-not (Test-Path -LiteralPath $voiceStart)) { throw "voice_bridge/start_voice_bridge.ps1 not found" }

& $voiceStart
& (Join-Path $PSScriptRoot "start_bridge.ps1") -Device $Device

$watchdog = Join-Path $PSScriptRoot "port_watchdog.ps1"
$watchdogPid = Join-Path $PSScriptRoot "port_watchdog.pid"
if (Test-Path -LiteralPath $watchdogPid) {
  $old = (Get-Content -LiteralPath $watchdogPid | Select-Object -First 1)
  if ($old -match "^\d+$") {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $old" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -like "*port_watchdog.ps1*") {
      Stop-Process -Id ([int]$old) -Force -ErrorAction SilentlyContinue
    }
  }
}
$watch = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", $watchdog) -WindowStyle Hidden -PassThru
Set-Content -LiteralPath $watchdogPid -Value $watch.Id -Encoding ASCII
Write-Output "Port watchdog started. PID=$($watch.Id)"
Write-Output "All PC bridges are running."
