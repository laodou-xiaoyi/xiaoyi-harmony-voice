param(
  [string]$Apk,
  [string]$ModelsDir,
  [string]$BridgeUrl,
  [string]$BridgeToken,
  [int]$VoicePort = 0,
  [switch]$SkipModels,
  [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $PSScriptRoot "tools"
$adb = if ($env:ADB_EXE) { $env:ADB_EXE } else { Join-Path $tools "adb.exe" }
if (-not (Test-Path -LiteralPath $adb)) { throw "adb.exe not found. Put platform-tools in pc_bridge\tools or set ADB_EXE." }
if (-not $Apk) { $Apk = Join-Path $root "dist\xiaoyi-android-2.2.12-debug.apk" }
if (-not (Test-Path -LiteralPath $Apk)) { throw "APK not found: $Apk" }

$lines = @(& $adb devices 2>&1)
$ready = @()
$unauthorized = @()
foreach ($line in $lines) {
  if ($line -match "^([^\s]+)\s+device(?:\s|$)") { $ready += $Matches[1] }
  elseif ($line -match "^([^\s]+)\s+unauthorized(?:\s|$)") { $unauthorized += $Matches[1] }
}
if ($ready.Count -eq 0) {
  if ($unauthorized.Count -gt 0) { throw "Android device is unauthorized. Tap Allow on the phone." }
  throw "No authorized Android device detected by ADB."
}
if ($ready.Count -gt 1) { throw "Multiple Android devices detected. Connect only one phone." }
$serial = $ready[0]

$cfgPath = Join-Path $root "voice_bridge\bridge.config.local.json"
$cfg = $null
if (Test-Path -LiteralPath $cfgPath) {
  try { $cfg = Get-Content -Raw -Encoding UTF8 -LiteralPath $cfgPath | ConvertFrom-Json } catch {}
}
if ($VoicePort -le 0) { $VoicePort = if ($cfg -and $cfg.port) { [int]$cfg.port } else { 17890 } }
if (-not $BridgeToken -and $cfg) { $BridgeToken = [string]$cfg.token }
if (-not $BridgeUrl) { $BridgeUrl = "https://192.168.1.45:$VoicePort" }

if (-not $SkipInstall) {
  Write-Output "Installing Android APK on $serial ..."
  $remoteApk = "/data/local/tmp/xiaoyi-install.apk"
  & $adb -s $serial push $Apk $remoteApk
  if ($LASTEXITCODE -ne 0) { throw "adb push APK failed." }
  Write-Output "If the phone shows a Huawei/Android install confirmation, tap Continue and enter the lock-screen password."
  & $adb -s $serial shell pm install -r -t $remoteApk
  if ($LASTEXITCODE -ne 0) { throw "pm install failed." }
  & $adb -s $serial shell rm -f $remoteApk | Out-Null
} else {
  Write-Output "Skipping APK install because -SkipInstall was set."
}

$remoteFiles = "/sdcard/Android/data/cn.xiaoyi.voice/files"
& $adb -s $serial shell mkdir -p $remoteFiles | Out-Null
if ($BridgeUrl -and $BridgeToken) {
  $tmp = Join-Path $env:TEMP ("xiaoyi-bridge-" + [Guid]::NewGuid().ToString("N") + ".txt")
  $content = $BridgeUrl + [Environment]::NewLine + $BridgeToken + [Environment]::NewLine
  [System.IO.File]::WriteAllText($tmp, $content, (New-Object System.Text.UTF8Encoding($false)))
  try {
    & $adb -s $serial push $tmp "$remoteFiles/bridge.txt"
    if ($LASTEXITCODE -ne 0) { throw "Failed to push bridge.txt" }
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
  Write-Output "Pushed bridge.txt ($BridgeUrl)."
}

if (-not $SkipModels -and $ModelsDir -and (Test-Path -LiteralPath $ModelsDir)) {
  Write-Output "Pushing local ASR/TTS models from $ModelsDir ..."
  & $adb -s $serial shell mkdir -p "$remoteFiles/models" | Out-Null
  $children = Get-ChildItem -LiteralPath $ModelsDir
  foreach ($child in $children) {
    & $adb -s $serial push $child.FullName "$remoteFiles/models/$($child.Name)"
    if ($LASTEXITCODE -ne 0) { throw "Failed to push model item: $($child.Name)" }
  }
  Write-Output "Models pushed."
} elseif (-not $SkipModels) {
  Write-Output "Models not pushed (use -ModelsDir or set it next time). App needs models in $remoteFiles/models."
}

& $adb -s $serial shell am start -n "cn.xiaoyi.voice/com.k2fsa.sherpa.onnx.VoiceActivity" | Out-Null
Write-Output "Android app installed and started."
