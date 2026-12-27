$ErrorActionPreference = "Stop"
$venvDir = Join-Path $PSScriptRoot ".venv"
$venvPython = Join-Path $venvDir "Scripts\python.exe"

if (-not (Test-Path -LiteralPath $venvPython)) {
  & python -m venv $venvDir
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to create Python virtual environment. Install Python 3.10+ first."
  }
}

& $venvPython -m pip install --upgrade pip
& $venvPython -m pip install -r (Join-Path $PSScriptRoot "requirements.txt")
if ($LASTEXITCODE -ne 0) {
  throw "Failed to install Python dependencies."
}
Write-Output "Dependencies ready: $venvPython"
