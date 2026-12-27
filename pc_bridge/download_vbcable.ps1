param(
  [string]$OutputPath = (Join-Path $PSScriptRoot "vendor\VBCABLE_Driver_Pack46.zip")
)

$ErrorActionPreference = "Stop"
$url = "https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip"
$expectedSize = 1324680
$parts = 16

$outputDir = Split-Path -Parent $OutputPath
New-Item -ItemType Directory -Force -Path $outputDir | Out-Null

if (Test-Path -LiteralPath $OutputPath) {
  $existing = Get-Item -LiteralPath $OutputPath
  if ($existing.Length -eq $expectedSize) {
    Write-Output "VB-CABLE 安装包已存在：$($existing.FullName)"
    Get-FileHash -Algorithm SHA256 -LiteralPath $OutputPath
    exit 0
  }
}

$chunk = [math]::Ceiling($expectedSize / $parts)
$workDir = Join-Path ([System.IO.Path]::GetFullPath($env:TEMP)) ("vbcable_parts_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $workDir | Out-Null

$processes = @()
try {
  for ($i = 0; $i -lt $parts; $i++) {
    $start = $i * $chunk
    $end = [math]::Min($expectedSize - 1, ($i + 1) * $chunk - 1)
    $partPath = Join-Path $workDir ("part_{0:D2}.bin" -f $i)
    $curlArgs = @(
      "-sS", "-L", "--fail", "--connect-timeout", "15", "--max-time", "240",
      "--range", "$start-$end", "-o", $partPath, $url
    )
    $proc = Start-Process -FilePath "curl.exe" -ArgumentList $curlArgs -WindowStyle Hidden -PassThru
    $processes += [PSCustomObject]@{
      Proc = $proc
      Part = $partPath
      Index = $i
    }
  }

  Write-Output "已启动 $parts 路并行下载（官方源），总大小 $expectedSize 字节..."
  $deadline = (Get-Date).AddSeconds(240)
  while ((Get-Date) -lt $deadline) {
    $running = @($processes | Where-Object { -not $_.Proc.HasExited })
    if ($running.Count -eq 0) { break }
    Start-Sleep -Seconds 2
  }

  $failed = @($processes | Where-Object {
    if (-not $_.Proc.HasExited) { $_.Proc.Kill() }
    ($_.Proc.ExitCode -ne 0)
  })
  if ($failed.Count -gt 0) {
    throw "VB-CABLE 下载失败：$($failed.Count) 个分片未完成。"
  }

  $fileStream = [System.IO.File]::Open(
    $OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write
  )
  try {
    foreach ($item in ($processes | Sort-Object Index)) {
      $bytes = [System.IO.File]::ReadAllBytes($item.Part)
      $fileStream.Write($bytes, 0, $bytes.Length)
    }
  } finally {
    $fileStream.Dispose()
  }
} finally {
  foreach ($item in $processes) {
    if (Test-Path -LiteralPath $item.Part) {
      Remove-Item -LiteralPath $item.Part -Force -ErrorAction SilentlyContinue
    }
  }
  if (Test-Path -LiteralPath $workDir) {
    Remove-Item -LiteralPath $workDir -Force -ErrorAction SilentlyContinue
  }
}

$finalItem = Get-Item -LiteralPath $OutputPath
if ($finalItem.Length -ne $expectedSize) {
  throw "VB-CABLE 安装包大小异常：$($finalItem.Length)，预期 $expectedSize。"
}
Write-Output "下载完成：$($finalItem.FullName)"
Get-FileHash -Algorithm SHA256 -LiteralPath $OutputPath
