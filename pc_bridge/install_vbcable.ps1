param(
  [switch]$Direct
)

$ErrorActionPreference = "Stop"
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$existingDevice = Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object {
  $_.FriendlyName -eq "VB-Audio Virtual Cable"
}
if ($existingDevice) {
  Write-Output "VB-CABLE is already installed: $($existingDevice.FriendlyName) [$($existingDevice.Status)]"
  exit 0
}

if (-not $isAdmin) {
  Write-Output "Requesting administrator permission for the virtual audio driver..."
  $argLine = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Direct'
  $childProcess = Start-Process -FilePath "powershell.exe" -ArgumentList $argLine -Verb RunAs -WindowStyle Hidden -PassThru
  $childProcess.WaitForExit()
  if ($childProcess.ExitCode -ne 0) {
    Write-Output "Driver installation did not complete. ExitCode=$($childProcess.ExitCode)"
    exit $childProcess.ExitCode
  }
  exit 0
}

$vendorDir = Join-Path $PSScriptRoot "vendor"
$zip = Join-Path $vendorDir "VBCABLE_Driver_Pack46.zip"
$extractDir = Join-Path $vendorDir "VBCABLE_Driver_Pack46"
$setup = Join-Path $extractDir "VBCABLE_Setup_x64.exe"
$expectedHash = "BC44E8974191A5A2427D6C979E2DAB08DBB09925F3F435DFA2F0BA3E45B6EB90"

if (-not (Test-Path -LiteralPath $zip) -or (Get-Item -LiteralPath $zip).Length -ne 1324680) {
  New-Item -ItemType Directory -Force -Path $vendorDir | Out-Null
  & curl.exe -L --fail --silent --show-error --connect-timeout 15 --max-time 240 --output $zip "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip"
  if ($LASTEXITCODE -ne 0) { throw "VB-CABLE download failed." }
}
$actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash
if ($actualHash -ne $expectedHash) {
  throw "VB-CABLE package hash mismatch: $actualHash"
}
if (-not (Test-Path -LiteralPath $setup)) {
  Expand-Archive -LiteralPath $zip -DestinationPath $extractDir -Force
}

$sig = Get-AuthenticodeSignature -LiteralPath $setup
if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "BUREL VINCENT") {
  throw "VB-CABLE setup signature verification failed: $($sig.Status)"
}
$driverSys = Join-Path $extractDir "vbaudio_cable64_win10.sys"
$driverSig = Get-AuthenticodeSignature -LiteralPath $driverSys
if ($driverSig.Status -ne "Valid" -or $driverSig.SignerCertificate.Subject -notmatch "BUREL VINCENT") {
  throw "VB-CABLE driver signature verification failed: $($driverSig.Status)"
}

Write-Output "Signature verified. Installing VB-CABLE..."
Write-Output "If Windows Security asks to trust the audio driver, click Install."
$setupProc = Start-Process -FilePath $setup -ArgumentList @("-i", "-h") -WorkingDirectory $extractDir -WindowStyle Hidden -PassThru
$setupProc.WaitForExit()
Write-Output "Setup exit code: $($setupProc.ExitCode)"

for ($attempt = 0; $attempt -lt 20; $attempt++) {
  Start-Sleep -Seconds 1
  $device = Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object {
    $_.FriendlyName -eq "VB-Audio Virtual Cable"
  }
  if ($device) {
    Write-Output "VB-CABLE installed successfully. Reboot Windows if CABLE Input is not listed yet."
    exit 0
  }
}
Write-Output "Driver package was not detected after setup. Windows may require a reboot or the driver prompt was declined."
exit 1
