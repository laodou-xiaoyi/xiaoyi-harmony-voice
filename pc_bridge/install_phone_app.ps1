$ErrorActionPreference = "Stop"
$hdc = Join-Path $PSScriptRoot "tools\hdc.exe"
$hap = Join-Path (Split-Path -Parent $PSScriptRoot) "app\dist\xiaoyi-harmony-2.2.17.hap"
$env:PATH = (Split-Path -Parent $hdc) + ";" + $env:PATH

if (-not (Test-Path -LiteralPath $hdc)) { throw "HDC executable not found: $hdc" }
if (-not (Test-Path -LiteralPath $hap)) { throw "Phone app package not found: $hap" }
$targets = @(& $hdc list targets 2>&1 | Where-Object { $_ -and $_ -notmatch "Empty" })
if ($targets.Count -eq 0) {
  throw "No HarmonyOS phone detected. Connect the phone and allow HDC debugging first."
}

Write-Output "Installing phone app..."
& $hdc install -r $hap
if ($LASTEXITCODE -ne 0) { throw "HDC install failed." }
& $hdc shell aa start -a EntryAbility -b cn.xiaoyi.voice.harmony
Write-Output "Phone app installed and started."
