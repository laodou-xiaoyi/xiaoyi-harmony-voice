param(
  [ValidateSet("auto", "harmony", "android")]
  [string]$Device = "auto"
)

$ErrorActionPreference = "Stop"
$voiceStart = Join-Path (Split-Path -Parent $PSScriptRoot) "voice_bridge\start_voice_bridge.ps1"
if (-not (Test-Path -LiteralPath $voiceStart)) { throw "voice_bridge/start_voice_bridge.ps1 not found" }

& $voiceStart
& (Join-Path $PSScriptRoot "start_bridge.ps1") -Device $Device
Write-Output "All PC bridges are running."
