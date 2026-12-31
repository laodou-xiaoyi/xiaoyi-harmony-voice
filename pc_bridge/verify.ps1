param([switch]$HarmonyBuild)

$ErrorActionPreference = "Stop"
$pcRoot = $PSScriptRoot
$repo = Split-Path -Parent $pcRoot
$failures = New-Object System.Collections.Generic.List[string]

function Fail-Check([string]$message) { $failures.Add($message) | Out-Null }
function Require-Check([bool]$ok, [string]$message) { if (-not $ok) { Fail-Check $message } }

$manifestPath = Join-Path $repo "architecture\tools.manifest.json"
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json

$actualTools = @()
$actualTools += Get-ChildItem -LiteralPath $pcRoot -File | Where-Object { $_.Extension -in ".ps1", ".py", ".cmd" } | ForEach-Object { "pc_bridge/" + $_.Name }
$actualTools += "voice_bridge/standalone.mjs"
$actualTools = @($actualTools | Sort-Object -Unique)
$expectedTools = @($manifest.operator_tools | Sort-Object -Unique)
Require-Check ($actualTools.Count -le [int]$manifest.max_operator_tools) ("tool budget exceeded: " + $actualTools.Count)
$toolDiff = @(Compare-Object $expectedTools $actualTools)
Require-Check ($toolDiff.Count -eq 0) ("tool manifest mismatch: " + (($toolDiff | ForEach-Object { $_.InputObject }) -join ", "))

$indexPath = Join-Path $repo "voice_bridge\index.js"
$indexText = Get-Content -LiteralPath $indexPath -Raw -Encoding UTF8
$blockMatch = [regex]::Match($indexText, "const allowedVoicePaths = new Set\(\[([\s\S]*?)\]\)")
Require-Check $blockMatch.Success "allowedVoicePaths gate block missing"
$actualRoutes = @()
if ($blockMatch.Success) {
  $actualRoutes = @([regex]::Matches($blockMatch.Groups[1].Value, '"/voice/[^"]+"') | ForEach-Object { $_.Value.Trim('"') } | Sort-Object -Unique)
}
$expectedRoutes = @($manifest.http_routes | Sort-Object -Unique)
Require-Check ($actualRoutes.Count -le [int]$manifest.max_http_routes) ("route budget exceeded: " + $actualRoutes.Count)
$routeDiff = @(Compare-Object $expectedRoutes $actualRoutes)
Require-Check ($routeDiff.Count -eq 0) ("route manifest mismatch: " + (($routeDiff | ForEach-Object { $_.InputObject }) -join ", "))
Require-Check (-not ($indexText -match '/voice/(debug|target|reply)"')) "legacy diagnostic route returned"
Require-Check (-not ($indexText -match 'codebuddy|CodeBuddy')) "background CodeBuddy bypass returned"

$profiles = Get-Content -LiteralPath (Join-Path $repo "voice_bridge\profiles.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$profileIds = @($profiles.profiles | ForEach-Object { $_.id } | Sort-Object -Unique)
$expectedProfiles = @($manifest.target_profiles | Sort-Object -Unique)
Require-Check ($profileIds.Count -le [int]$manifest.max_target_profiles) ("target profile budget exceeded: " + $profileIds.Count)
$profileDiff = @(Compare-Object $expectedProfiles $profileIds)
Require-Check ($profileDiff.Count -eq 0) ("target profile manifest mismatch: " + (($profileDiff | ForEach-Object { $_.InputObject }) -join ", "))
Require-Check (@($profiles.profiles | Where-Object { $_.send -ne $true -or -not $_.reply }).Count -eq 0) "non-actionable target profile present"

$psFiles = @(Get-ChildItem -LiteralPath $pcRoot -Filter *.ps1 -File) + @(Get-ChildItem -LiteralPath (Join-Path $repo "voice_bridge") -Filter *.ps1 -File)
foreach ($file in $psFiles) {
  $tokens = $null; $parseErrors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors)
  if ($parseErrors.Count -gt 0) { Fail-Check ("PowerShell syntax: " + $file.Name) }
}

$injectorAst = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $repo "voice_bridge\win_injector.ps1"), [ref]$null, [ref]$null)
$injectorHelpers = @($injectorAst.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object { $_.Name } | Sort-Object -Unique)
$injectorCommands = @($injectorAst.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ -and ($_ -match '^(Test|Get|Resolve)-') } | Sort-Object -Unique)
$missingHelpers = @($injectorCommands | Where-Object { $_ -notin $injectorHelpers -and $_ -notin @("Get-Item", "Get-Content", "Get-Process", "Test-Path") })
Require-Check ($missingHelpers.Count -eq 0) ("undefined injector helper: " + ($missingHelpers -join ", "))

$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
Require-Check ([bool]$node) "node.exe not found"
if ($node) {
  $nodeFiles = @(Get-ChildItem -LiteralPath (Join-Path $repo "voice_bridge") -File | Where-Object { $_.Extension -in ".js", ".mjs" })
  foreach ($file in $nodeFiles) {
    & $node --check $file.FullName 2>$null
    if ($LASTEXITCODE -ne 0) { Fail-Check ("JavaScript syntax: " + $file.Name) }
  }
}

Push-Location (Join-Path $repo "voice_bridge")
try {
  & npm.cmd test
  if ($LASTEXITCODE -ne 0) { Fail-Check "voice_bridge npm test failed" }
} finally { Pop-Location }

$mainFiles = @()
$mainFiles += Get-ChildItem -LiteralPath (Join-Path $repo "voice_bridge") -File | Where-Object { $_.Extension -in ".js", ".mjs", ".ps1" -and $_.Name -notlike "test-*" }
$mainFiles += Get-ChildItem -LiteralPath $pcRoot -File | Where-Object { $_.Extension -in ".py", ".ps1", ".cmd" }
$mainFiles += Get-ChildItem -LiteralPath (Join-Path $repo "app") -Recurse -File | Where-Object { $_.Extension -in ".ets", ".ts" -and $_.FullName -notmatch '\\(build|oh_modules)\\' }
$mainLines = ($mainFiles | ForEach-Object { [System.IO.File]::ReadAllLines($_.FullName).Count } | Measure-Object -Sum).Sum
Require-Check ($mainLines -le [int]$manifest.max_main_lines_after_10_percent_reduction) ("main line budget exceeded: " + $mainLines)

$liveMetrics = $null
$listener = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq 17891 } | Select-Object -First 1
if ($listener) {
  $cfg = Get-Content -LiteralPath (Join-Path $repo "voice_bridge\bridge.config.local.json") -Raw -Encoding UTF8 | ConvertFrom-Json
  $cert = Join-Path $repo "voice_bridge\tls\bridge-cert.pem"
  if ($cfg.host -eq "0.0.0.0" -and (Test-Path -LiteralPath $cert)) {
    try {
      $raw = & curl.exe --silent --show-error --cacert $cert "https://192.168.31.64:17891/voice/health"
      $liveMetrics = $raw | ConvertFrom-Json
    } catch {}
  }
}
if ($liveMetrics) { Require-Check ($null -ne $liveMetrics.metrics) "live health response lacks observability metrics" }

if ($HarmonyBuild) {
  $ascii = "C:\Users\dhs51\xiaoyi-harmony"
  $sourceApp = Join-Path $repo "app"
  Copy-Item -Path (Join-Path $sourceApp "entry\src\main\ets\*") -Destination (Join-Path $ascii "entry\src\main\ets") -Recurse -Force
  Copy-Item -Path (Join-Path $sourceApp "entry\src\main\resources\*") -Destination (Join-Path $ascii "entry\src\main\resources") -Recurse -Force
  Copy-Item -LiteralPath (Join-Path $sourceApp "AppScope\app.json5") -Destination (Join-Path $ascii "AppScope\app.json5") -Force
  Copy-Item -Path (Join-Path $sourceApp "AppScope\resources\*") -Destination (Join-Path $ascii "AppScope\resources") -Recurse -Force
  $toolRoot = $env:XIAOYI_HARMONY_TOOLCHAIN
  if (-not $toolRoot) {
    $foundTool = Get-ChildItem -Path "D:\*\xiaoyi-voice\harmony" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($foundTool) { $toolRoot = $foundTool.FullName }
  }
  if (-not $toolRoot -or -not (Test-Path -LiteralPath $toolRoot)) { Fail-Check "Harmony toolchain root not found" }
  if ($toolRoot -and (Test-Path -LiteralPath $toolRoot)) { & subst.exe Y: $toolRoot }
  try {
    $env:DEVECO_CLI_CLT_PATH = "Y:/clt/command-line-tools"
    $jdk = Get-ChildItem -Path "D:\*\xiaoyi-voice-P30\tools\jdk17\jdk-*" -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($jdk) { $env:JAVA_HOME = $jdk.FullName } else { Fail-Check "Harmony JDK not found" }
    Push-Location $ascii
    try {
      & "C:\Program Files\nodejs\node.exe" "Y:\tools\package\dist\cli.js" build --modules entry --product default --build-mode release
      if ($LASTEXITCODE -ne 0) { Fail-Check "Harmony release build failed" }
    } finally { Pop-Location }
  } finally { & subst.exe Y: /D }
}

Write-Output ("VERIFY tools=" + $actualTools.Count + " routes=" + $actualRoutes.Count + " profiles=" + $profileIds.Count + " mainLines=" + $mainLines)
if ($liveMetrics) {
  Write-Output ("VERIFY live.requestCount=" + $liveMetrics.metrics.requests + " modelCalls=" + $liveMetrics.metrics.modelCalls + " avgMs=" + $liveMetrics.metrics.avgMs + " p95Ms=" + $liveMetrics.metrics.p95Ms + " errorRatePercent=" + $liveMetrics.metrics.errorRatePercent + " directPaidApiCostUsd=" + $liveMetrics.metrics.directPaidApiCostUsd)
}
if ($failures.Count -gt 0) {
  $failures | ForEach-Object { Write-Output ("VERIFY_FAIL " + $_) }
  exit 1
}
Write-Output "VERIFY_PASS"
