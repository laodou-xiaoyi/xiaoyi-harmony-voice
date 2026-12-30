$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $node) { throw "Node.js not found. Install Node.js 18+ first." }

$configPath = Join-Path $root "bridge.config.local.json"
if (-not (Test-Path -LiteralPath $configPath)) {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  $token = -join ($bytes | ForEach-Object { $_.ToString("x2") })
  $port = if ($env:XIAOYI_VOICE_PORT -match "^\d+$") { [int]$env:XIAOYI_VOICE_PORT } else { 17891 }
  $tlsCertPath = Join-Path $root "tls\bridge-cert.pem"
  $tlsKeyPath = Join-Path $root "tls\bridge-key.pem"
  $useTls = (Test-Path -LiteralPath $tlsCertPath) -and (Test-Path -LiteralPath $tlsKeyPath)
  $cfg = [ordered]@{
    host = if ($useTls) { "0.0.0.0" } else { "127.0.0.1" }
    port = $port
    token = $token
    debug = $false
    standalone = $true
    codebuddyModel = "deepseek-v4.1-flash"
    codebuddyEffort = "minimal"
    codebuddyCwd = (Split-Path -Parent $root)
    tlsCert = if ($useTls) { $tlsCertPath.Replace("\", "/") } else { "" }
    tlsKey = if ($useTls) { $tlsKeyPath.Replace("\", "/") } else { "" }
    dshPluginUrl = "http://127.0.0.1:17890"
    dshPluginToken = ""
  }
  [System.IO.File]::WriteAllText($configPath, ($cfg | ConvertTo-Json -Depth 4), (New-Object System.Text.UTF8Encoding($false)))
  Write-Output "Created local voice bridge config with a random token."
}

$localConfig = Get-Content -Raw -Encoding UTF8 -LiteralPath $configPath | ConvertFrom-Json
$configuredBridgePort = if ($localConfig.port) { [int]$localConfig.port } else { 17890 }
try {
  $pluginHealth = Invoke-RestMethod -Uri ("http://127.0.0.1:" + $configuredBridgePort + "/voice/health") -TimeoutSec 2
  if ($pluginHealth.ok -eq $true -and $pluginHealth.standalone -ne $true) {
    Write-Output ("DSH plugin voice bridge is already running on port " + $configuredBridgePort + "; skipping standalone.")
    exit 0
  }
} catch {}

$nodeModules = Join-Path $root "node_modules\classic-level"
if (-not (Test-Path -LiteralPath $nodeModules)) {
  Write-Output "Installing voice bridge dependencies..."
  Push-Location $root
  & cmd.exe /c "npm.cmd install --omit=dev"
  $npmCode = $LASTEXITCODE
  Pop-Location
  if ($npmCode -ne 0) { throw "npm install failed in voice_bridge." }
}

$pidFile = Join-Path $root "voice_bridge.pid"
if (Test-Path -LiteralPath $pidFile) {
  $old = (Get-Content -LiteralPath $pidFile | Select-Object -First 1)
  if ($old -match "^\d+$") {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $old" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -like "*standalone.mjs*") {
      Stop-Process -Id ([int]$old) -Force -ErrorAction SilentlyContinue
    }
  }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}
$stale = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $_.Name -eq "node.exe" -and $_.CommandLine -like "*standalone.mjs*"
}
foreach ($proc in $stale) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 300

$logDir = Join-Path $root "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$out = Join-Path $logDir "voice_bridge.out.log"
$err = Join-Path $logDir "voice_bridge.err.log"
[System.IO.File]::WriteAllText($out, "")
[System.IO.File]::WriteAllText($err, "")
$child = Start-Process -FilePath $node -ArgumentList @("standalone.mjs") -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
Set-Content -LiteralPath $pidFile -Value $child.Id -Encoding ASCII
Start-Sleep -Seconds 2
if (-not (Get-Process -Id $child.Id -ErrorAction SilentlyContinue)) {
  Write-Output "Voice bridge exited early:"
  if (Test-Path -LiteralPath $err) { Get-Content -Encoding UTF8 -LiteralPath $err }
  exit 1
}
Write-Output "Voice bridge started. PID=$($child.Id)"
if (Test-Path -LiteralPath $out) { Get-Content -Encoding UTF8 -LiteralPath $out -Tail 8 }
