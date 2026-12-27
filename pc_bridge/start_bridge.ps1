param(
  [ValidateSet("windows", "test", "echo", "idle")]
  [string]$Mode = "windows",
  [ValidateSet("auto", "harmony", "android")]
  [string]$Device = "auto",
  [switch]$NoHdc,
  [switch]$Foreground
)

$ErrorActionPreference = "Stop"
$bridge = Join-Path $PSScriptRoot "audio_bridge.py"
$venvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
$pidFile = Join-Path $PSScriptRoot "bridge.pid"
$logDir = Join-Path $PSScriptRoot "logs"
$outLog = Join-Path $logDir "bridge.out.log"
$errLog = Join-Path $logDir "bridge.err.log"

if (-not (Test-Path -LiteralPath $venvPython)) {
  & (Join-Path $PSScriptRoot "install_deps.ps1")
}
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

if (-not $NoHdc) {
  & (Join-Path $PSScriptRoot "setup_device_ports.ps1") -Device $Device
}

if (-not $Foreground) {
  if (Test-Path -LiteralPath $pidFile) {
    $oldPidText = (Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($oldPidText -match "^\d+$") {
      $oldProc = Get-CimInstance Win32_Process -Filter "ProcessId = $oldPidText" -ErrorAction SilentlyContinue
      if ($oldProc -and $oldProc.CommandLine -like "*audio_bridge.py*") {
        Stop-Process -Id ([int]$oldPidText) -Force -ErrorAction SilentlyContinue
      }
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }

  $stale = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -eq "python.exe" -and $_.CommandLine -like "*audio_bridge.py*"
  }
  foreach ($proc in $stale) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 500

  [System.IO.File]::WriteAllText($outLog, "")
  [System.IO.File]::WriteAllText($errLog, "")
  $pythonArgs = @("-u", $bridge, "--mode", $Mode)
  $proc = Start-Process -FilePath $venvPython -ArgumentList $pythonArgs -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  Set-Content -LiteralPath $pidFile -Value $proc.Id -Encoding ASCII
  Start-Sleep -Seconds 2
  $running = Get-Process -Id $proc.Id -ErrorAction SilentlyContinue
  if (-not $running) {
    Write-Output "Bridge exited early. Error log:"
    if (Test-Path -LiteralPath $errLog) { Get-Content -Encoding UTF8 -LiteralPath $errLog }
    exit 1
  }
  Write-Output "Bridge started. PID=$($proc.Id), mode=$Mode"
  Write-Output "Log: $outLog"
  if (Test-Path -LiteralPath $outLog) {
    Get-Content -Encoding UTF8 -LiteralPath $outLog -Tail 12
  }
} else {
  & $venvPython -u $bridge --mode $Mode --verbose
}
