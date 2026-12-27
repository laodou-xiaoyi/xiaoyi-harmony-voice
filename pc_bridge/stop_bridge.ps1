$ErrorActionPreference = "Continue"
$pidFile = Join-Path $PSScriptRoot "bridge.pid"

if (Test-Path -LiteralPath $pidFile) {
  $pidText = (Get-Content -LiteralPath $pidFile | Select-Object -First 1)
  if ($pidText -match "^\d+$") {
    Stop-Process -Id ([int]$pidText) -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

$stale = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -eq "python.exe" -and $_.CommandLine -like "*audio_bridge.py*"
}
foreach ($proc in $stale) {
  Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Output "Phone speaker bridge stopped."
