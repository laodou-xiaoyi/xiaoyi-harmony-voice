param(
  [ValidateSet("start", "stop", "status")]
  [string]$Action = "start",
  [ValidateSet("windows", "test", "echo", "idle")]
  [string]$Mode = "windows",
  [ValidateSet("auto", "harmony", "android")]
  [string]$Device = "auto",
  [switch]$Autostart
)

$ErrorActionPreference = "Stop"
$pcRoot = $PSScriptRoot
$repoRoot = Split-Path -Parent $pcRoot
$voiceRoot = Join-Path $repoRoot "voice_bridge"
$logDir = Join-Path $pcRoot "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Write-AutostartLog([string]$message) {
  if (-not $Autostart) { return }
  $line = (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + " " + $message
  Add-Content -LiteralPath (Join-Path $logDir "autostart.log") -Value $line -Encoding UTF8
}

function Stop-Processes([string]$name, [string]$pattern) {
  $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -eq $name -and $_.CommandLine -like $pattern
  }
  foreach ($proc in $procs) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
}
function Stop-FromPidFile([string]$pidFile, [string]$pattern) {
  if (Test-Path -LiteralPath $pidFile) {
    $pidText = (Get-Content -LiteralPath $pidFile | Select-Object -First 1)
    if ($pidText -match "^\d+$") {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $pidText" -ErrorAction SilentlyContinue
      if ($proc -and $proc.CommandLine -like $pattern) { Stop-Process -Id ([int]$pidText) -Force -ErrorAction SilentlyContinue }
    }
    Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
  }
}

function Stop-VoiceBridge {
  Stop-FromPidFile (Join-Path $voiceRoot "voice_bridge.pid") "*standalone.mjs*"
  Stop-Processes "node.exe" "*standalone.mjs*"
  Write-Output "Voice bridge stopped."
}

function Stop-AudioBridge {
  Stop-FromPidFile (Join-Path $pcRoot "bridge.pid") "*audio_bridge.py*"
  Stop-Processes "python.exe" "*audio_bridge.py*"
  Write-Output "Phone speaker bridge stopped."
}

function Stop-Watchdog {
  Stop-FromPidFile (Join-Path $pcRoot "port_watchdog.pid") "*port_watchdog.ps1*"
  Stop-Processes "powershell.exe" "*port_watchdog.ps1*"
}

function Start-VoiceBridge {
  $node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
  if (-not $node) { throw "Node.js not found. Install Node.js 22.5+ first." }
  $configPath = Join-Path $voiceRoot "bridge.config.local.json"
  if (-not (Test-Path -LiteralPath $configPath)) {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes); $rng.Dispose()
    $token = -join ($bytes | ForEach-Object { $_.ToString("x2") })
    $tlsCertPath = Join-Path $voiceRoot "tls\bridge-cert.pem"
    $tlsKeyPath = Join-Path $voiceRoot "tls\bridge-key.pem"
    $useTls = (Test-Path -LiteralPath $tlsCertPath) -and (Test-Path -LiteralPath $tlsKeyPath)
    $cfg = [ordered]@{
      host = if ($useTls) { "0.0.0.0" } else { "127.0.0.1" }
      port = if ($env:XIAOYI_VOICE_PORT -match "^\d+$") { [int]$env:XIAOYI_VOICE_PORT } else { 17891 }
      token = $token
      standalone = $true
      tlsCert = if ($useTls) { $tlsCertPath.Replace("\\", "/") } else { "" }
      tlsKey = if ($useTls) { $tlsKeyPath.Replace("\\", "/") } else { "" }
      dshPluginUrl = "http://127.0.0.1:17890"
      dshPluginToken = ""
    }
    [System.IO.File]::WriteAllText($configPath, ($cfg | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
    Write-Output "Created local voice bridge config with a random token."
  }

  $cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json
  $voicePort = if ($cfg.port) { [int]$cfg.port } else { 17891 }
  try {
    $health = Invoke-RestMethod -Uri ("http://127.0.0.1:" + $voicePort + "/voice/health") -TimeoutSec 2
    if ($health.ok -eq $true -and $health.standalone -ne $true) {
      Write-Output ("DSH plugin voice bridge is already running on port " + $voicePort + "; skipping standalone.")
      Write-AutostartLog ("DSH plugin voice bridge already running port=" + $voicePort)
      return
    }
  } catch {}

  if (-not (Test-Path -LiteralPath (Join-Path $voiceRoot "node_modules\classic-level"))) {
    Push-Location $voiceRoot
    try { & cmd.exe /c "npm.cmd install --omit=dev"; if ($LASTEXITCODE -ne 0) { throw "npm install failed in voice_bridge." } }
    finally { Pop-Location }
  }
  Stop-VoiceBridge
  Start-Sleep -Milliseconds 300
  $out = Join-Path $voiceRoot "logs\voice_bridge.out.log"
  $err = Join-Path $voiceRoot "logs\voice_bridge.err.log"
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null
  [System.IO.File]::WriteAllText($out, ""); [System.IO.File]::WriteAllText($err, "")
  $child = Start-Process -FilePath $node -ArgumentList @("standalone.mjs") -WorkingDirectory $voiceRoot -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
  Set-Content -LiteralPath (Join-Path $voiceRoot "voice_bridge.pid") -Value $child.Id -Encoding ASCII
  Start-Sleep -Seconds 2
  if (-not (Get-Process -Id $child.Id -ErrorAction SilentlyContinue)) {
    if (Test-Path -LiteralPath $err) { Get-Content -Encoding UTF8 -LiteralPath $err }
    throw "Voice bridge exited early."
  }
  Write-Output ("Voice bridge started. PID=" + $child.Id)
  Write-AutostartLog ("voice bridge started PID=" + $child.Id)
}

function Start-AudioBridge {
  $python = Join-Path $pcRoot ".venv\Scripts\python.exe"
  if (-not (Test-Path -LiteralPath $python)) { & (Join-Path $pcRoot "install_deps.ps1") }
  & (Join-Path $pcRoot "setup_device_ports.ps1") -Device $Device
  Stop-AudioBridge
  Start-Sleep -Milliseconds 400
  $outLog = Join-Path $logDir "bridge.out.log"
  $errLog = Join-Path $logDir "bridge.err.log"
  [System.IO.File]::WriteAllText($outLog, ""); [System.IO.File]::WriteAllText($errLog, "")
  $proc = Start-Process -FilePath $python -ArgumentList @("-u", (Join-Path $pcRoot "audio_bridge.py"), "--mode", $Mode) -WorkingDirectory $pcRoot -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
  Set-Content -LiteralPath (Join-Path $pcRoot "bridge.pid") -Value $proc.Id -Encoding ASCII
  Start-Sleep -Seconds 2
  if (-not (Get-Process -Id $proc.Id -ErrorAction SilentlyContinue)) {
    if (Test-Path -LiteralPath $errLog) { Get-Content -Encoding UTF8 -LiteralPath $errLog }
    throw "Audio bridge exited early."
  }
  Write-Output ("Bridge started. PID=" + $proc.Id + ", mode=" + $Mode)
  Write-AutostartLog ("audio bridge started PID=" + $proc.Id + " mode=" + $Mode)
}

function Start-Watchdog {
  $existing = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Name -eq "powershell.exe" -and $_.CommandLine -like "*port_watchdog.ps1*"
  } | Select-Object -First 1
  if ($existing) {
    Set-Content -LiteralPath (Join-Path $pcRoot "port_watchdog.pid") -Value $existing.ProcessId -Encoding ASCII
    Write-Output ("Port watchdog already running. PID=" + $existing.ProcessId)
    Write-AutostartLog ("port watchdog already running PID=" + $existing.ProcessId)
    return
  }
  $watch = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", (Join-Path $pcRoot "port_watchdog.ps1")) -WindowStyle Hidden -PassThru
  Set-Content -LiteralPath (Join-Path $pcRoot "port_watchdog.pid") -Value $watch.Id -Encoding ASCII
  Write-Output ("Port watchdog started. PID=" + $watch.Id)
  Write-AutostartLog ("port watchdog started PID=" + $watch.Id)
}

if ($Action -eq "stop") {
  Stop-AudioBridge
  Stop-Watchdog
  Stop-VoiceBridge
  Stop-Processes "powershell.exe" "*address_notice.ps1*"
  Write-Output "All PC bridges stopped."
  exit 0
}

if ($Action -eq "status") {
  $ports = 17891, 18080, 18081
  $listeners = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in $ports }
  $listeners | Sort-Object LocalPort | Select-Object LocalAddress, LocalPort, OwningProcess | Format-Table -AutoSize
  exit 0
}

Write-AutostartLog ("start begin user=" + [System.Security.Principal.WindowsIdentity]::GetCurrent().Name)
$voiceFailed = $false
try { Start-VoiceBridge } catch {
  if (-not $Autostart) { throw }
  $voiceFailed = $true
  Write-AutostartLog ("voice bridge start failed: " + $_.Exception.Message)
}
try { Start-AudioBridge } catch {
  if (-not $Autostart) { throw }
  Write-AutostartLog ("audio bridge skipped until a phone is available: " + $_.Exception.Message)
}
Start-Watchdog
Write-AutostartLog "start finish"
if ($voiceFailed) { throw "Voice bridge failed during autostart." }
Write-Output "All enabled PC bridges are running."
