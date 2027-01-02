# Repeatable Android bridge JVM test runner (offline, no Gradle/JUnit needed).
# 1) ensures an openssl fixture (CA + leaf with IP SAN + no-SAN leaf + p12 + SPKI pin)
# 2) compiles BridgeDiscovery.kt, BridgeUdp.kt and BridgeDiscoveryTest.kt with the Kotlin compiler from the Gradle cache
# 3) runs all Kotlin checks, including the 5 TLS fixture cases (verifyHealthOnce with allowLoopback = true)
# Exit code: 0 = all checks passed, 1 = failure or setup problem.
$ErrorActionPreference = 'Continue'  # native stderr (openssl progress) must not abort the script; exit codes are checked explicitly
$root = Split-Path -Parent $PSScriptRoot
$fixture = if ($env:XIAOYI_TEST_FIXTURE) { $env:XIAOYI_TEST_FIXTURE } else { Join-Path $env:TEMP 'xiaoyi-bridge-fixture' }
$outDir = if ($env:XIAOYI_KT_OUT) { $env:XIAOYI_KT_OUT } else { Join-Path $env:TEMP 'xiaoyi-kt-test-out' }

function Find-Tool([string]$name, [string[]]$fallbacks) {
  $cmd = Get-Command $name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($f in $fallbacks) { if ($f -and (Test-Path -LiteralPath $f)) { return $f } }
  return $null
}

$openssl = Find-Tool 'openssl' @(
  (Join-Path $env:ProgramFiles 'Git\usr\bin\openssl.exe'),
  (Join-Path $env:ProgramFiles 'Git\mingw64\bin\openssl.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Git\usr\bin\openssl.exe')
)
if (-not $openssl) { Write-Host 'FAIL: openssl not found (install Git for Windows or OpenSSL)'; exit 1 }

$java = $null
if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin\java.exe'))) { $java = Join-Path $env:JAVA_HOME 'bin\java.exe' }
if (-not $java) { $java = Find-Tool 'java' @() }
if (-not $java) { Write-Host 'FAIL: java not found (set JAVA_HOME to a JDK 17)'; exit 1 }

function Ensure-Fixture {
  $needed = @('ca.pem', 'leaf.pem', 'pin.txt', 'server.p12', 'server-nosan.p12')
  $missing = $needed | Where-Object { -not (Test-Path -LiteralPath (Join-Path $fixture $_)) }
  if (-not $missing) { return }
  Write-Host "fixture: generating in $fixture"
  New-Item -ItemType Directory -Force -Path $fixture | Out-Null
  Push-Location $fixture
  try {
    & $openssl req -x509 -newkey rsa:2048 -nodes -keyout ca-key.pem -out ca.pem -days 1825 -subj '/CN=xiaoyi-bridge-test-ca' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign,digitalSignature' 2>&1 | Out-Null
    & $openssl req -x509 -newkey rsa:2048 -nodes -keyout other-ca-key.pem -out other-ca.pem -days 1825 -subj '/CN=xiaoyi-bridge-test-other-ca' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign,digitalSignature' 2>&1 | Out-Null
    & $openssl req -newkey rsa:2048 -nodes -keyout leaf-key.pem -out leaf.csr -subj '/CN=xiaoyi-voice-bridge' 2>&1 | Out-Null
    [IO.File]::WriteAllText((Join-Path $fixture 'ext.cnf'), "basicConstraints=critical,CA:FALSE`nkeyUsage=critical,digitalSignature,keyEncipherment`nextendedKeyUsage=serverAuth`nsubjectAltName=DNS:localhost,IP:127.0.0.1,IP:192.168.1.82`n")
    & $openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out leaf.pem -days 1825 -extfile ext.cnf 2>&1 | Out-Null
    & $openssl pkcs12 -export -inkey leaf-key.pem -in leaf.pem -out server.p12 -passout pass:changeit 2>&1 | Out-Null
    & $openssl req -newkey rsa:2048 -nodes -keyout leaf-nosan-key.pem -out leaf-nosan.csr -subj '/CN=xiaoyi-voice-bridge-nosan' 2>&1 | Out-Null
    [IO.File]::WriteAllText((Join-Path $fixture 'ext-nosan.cnf'), "basicConstraints=critical,CA:FALSE`nkeyUsage=critical,digitalSignature,keyEncipherment`nextendedKeyUsage=serverAuth`nsubjectAltName=DNS:localhost`n")
    & $openssl x509 -req -in leaf-nosan.csr -CA ca.pem -CAkey ca-key.pem -CAcreateserial -out leaf-nosan.pem -days 1825 -extfile ext-nosan.cnf 2>&1 | Out-Null
    & $openssl pkcs12 -export -inkey leaf-nosan-key.pem -in leaf-nosan.pem -out server-nosan.p12 -passout pass:changeit 2>&1 | Out-Null
    & $openssl x509 -in leaf.pem -pubkey -noout | Set-Content -LiteralPath (Join-Path $fixture 'pub.pem') -Encoding Ascii
    & $openssl pkey -in pub.pem -pubin -outform DER -out spki.der 2>&1 | Out-Null
    & $openssl dgst -sha256 -binary -out spki.bin spki.der 2>&1 | Out-Null
    $pin = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $fixture 'spki.bin')))
    [IO.File]::WriteAllText((Join-Path $fixture 'pin.txt'), $pin)
  } finally { Pop-Location }
  foreach ($n in $needed) { if (-not (Test-Path -LiteralPath (Join-Path $fixture $n))) { Write-Host "FAIL: fixture generation missing $n"; exit 1 } }
}

Ensure-Fixture

$cache = if ($env:XIAOYI_GRADLE_CACHE) { $env:XIAOYI_GRADLE_CACHE } else { Join-Path $env:USERPROFILE '.gradle\caches\modules-2\files-2.1' }
function Find-Jar([string]$pattern) {
  $hit = Get-ChildItem -Path $cache -Recurse -Filter $pattern -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $hit) { Write-Host "FAIL: missing jar $pattern under $cache"; exit 1 }
  return $hit.FullName
}
$compiler = Find-Jar 'kotlin-compiler-embeddable-*.jar'
$stdlib = Find-Jar 'kotlin-stdlib-1.7.*.jar'
$stdlibCommon = Find-Jar 'kotlin-stdlib-common-1.7.*.jar'
$scriptRuntime = Find-Jar 'kotlin-script-runtime-*.jar'
$reflect = Find-Jar 'kotlin-reflect-1.7.*.jar'
$trove = Find-Jar 'trove4j-*.jar'
$daemon = Find-Jar 'kotlin-daemon-embeddable-*.jar'
$json = Find-Jar 'json-20180813.jar'
$annotations = Find-Jar 'annotations-13.0.jar'

$compilerCp = @($compiler, $stdlib, $stdlibCommon, $scriptRuntime, $reflect, $trove, $daemon, $json, $annotations) -join ';'
$targetCp = @($stdlib, $json) -join ';'

$mainDir = Join-Path $root 'android\app\src\main\java\com\k2fsa\sherpa\onnx\bridge'
$testFile = Join-Path $root 'android\app\src\test\java\com\k2fsa\sherpa\onnx\bridge\BridgeDiscoveryTest.kt'
Remove-Item -LiteralPath $outDir -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Write-Host 'compile: BridgeDiscovery.kt BridgeUdp.kt BridgeDiscoveryTest.kt'
& $java -cp $compilerCp org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 1.8 -classpath $targetCp -d $outDir (Join-Path $mainDir 'BridgeDiscovery.kt') (Join-Path $mainDir 'BridgeUdp.kt') $testFile
if ($LASTEXITCODE -ne 0) { Write-Host 'FAIL: kotlin compile failed'; exit 1 }

Write-Host "run: fixture=$fixture"
& $java -cp "$outDir;$targetCp" "-DXIAOYI_TEST_FIXTURE=$fixture" com.k2fsa.sherpa.onnx.bridge.BridgeDiscoveryTest
$code = $LASTEXITCODE
if ($code -ne 0) { Write-Host 'BRIDGE_TESTS_FAIL'; exit 1 }
Write-Host 'BRIDGE_TESTS_PASS'
exit 0
