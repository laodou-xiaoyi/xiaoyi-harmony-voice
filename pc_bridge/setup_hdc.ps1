param(
  [string]$HdcExe
)

$ErrorActionPreference = "Stop"
if (-not $HdcExe) {
  $HdcExe = Join-Path $PSScriptRoot "tools\hdc.exe"
}
if (-not (Test-Path -LiteralPath $HdcExe)) {
  throw "HDC executable not found: $HdcExe"
}

$toolDir = Split-Path -Parent $HdcExe
$env:PATH = "$toolDir;$env:PATH"

$targets = @(& $HdcExe list targets 2>&1 | Where-Object { $_ -and $_ -notmatch "Empty" })
if ($targets.Count -eq 0) {
  throw "No HarmonyOS phone detected. Connect the phone by USB and enable HDC debugging."
}
Write-Output "Phone connected: $($targets -join ', ')"

foreach ($port in 18080, 18081) {
  & $HdcExe fport rm "tcp:$port" "tcp:$port" 2>$null | Out-Null
  $result = & $HdcExe rport "tcp:$port" "tcp:$port" 2>&1
  if ($LASTEXITCODE -ne 0) {
    throw ('Failed to create HDC reverse port {0}: {1}' -f $port, $result)
  }
  Write-Output "HDC reverse port ready: tcp:$port"
}
