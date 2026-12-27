$ErrorActionPreference = "Continue"
$root = $PSScriptRoot
$pidFile = Join-Path $root "voice_bridge.pid"
if (Test-Path -LiteralPath $pidFile) {
  $pidText = (Get-Content -LiteralPath $pidFile | Select-Object -First 1)
  if ($pidText -match "^\d+$") { Stop-Process -Id ([int]$pidText) -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}
$stale = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -eq "node.exe" -and $_.CommandLine -like "*standalone.mjs*"
}
foreach ($proc in $stale) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
Write-Output "Voice bridge stopped."
