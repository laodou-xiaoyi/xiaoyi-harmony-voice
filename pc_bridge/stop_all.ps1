$ErrorActionPreference = "Continue"
& (Join-Path $PSScriptRoot "stop_bridge.ps1")
$voiceStop = Join-Path (Split-Path -Parent $PSScriptRoot) "voice_bridge\stop_voice_bridge.ps1"
if (Test-Path -LiteralPath $voiceStop) { & $voiceStop }
Write-Output "All PC bridges stopped."
