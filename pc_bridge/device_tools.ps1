function Invoke-DeviceCommand {
  param(
    [Parameter(Mandatory = $true)][string]$FilePath,
    [string[]]$Arguments = @(),
    [int]$TimeoutMs = 4000
  )

  if (-not (Test-Path -LiteralPath $FilePath)) {
    return [pscustomobject]@{
      TimedOut = $false
      StartFailed = $true
      ExitCode = -1
      Output = @("tool not found: $FilePath")
    }
  }

  $quoted = foreach ($arg in $Arguments) {
    if ($arg -match '[\s"]') { '"' + ($arg -replace '"', '\"') + '"' } else { $arg }
  }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $FilePath
  $psi.Arguments = ($quoted -join " ")
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    [void]$proc.Start()
  } catch {
    return [pscustomobject]@{
      TimedOut = $false
      StartFailed = $true
      ExitCode = -1
      Output = @($_.Exception.Message)
    }
  }

  $outTask = $proc.StandardOutput.ReadToEndAsync()
  $errTask = $proc.StandardError.ReadToEndAsync()
  $exited = $proc.WaitForExit($TimeoutMs)
  if (-not $exited) {
    try { $proc.Kill() } catch {}
    try { [void]$proc.WaitForExit(1000) } catch {}
    return [pscustomobject]@{
      TimedOut = $true
      StartFailed = $false
      ExitCode = $null
      Output = @()
    }
  }

  $stdout = $outTask.GetAwaiter().GetResult()
  $stderr = $errTask.GetAwaiter().GetResult()
  $lines = @()
  if ($stdout) { $lines += ($stdout -split "\r?\n") }
  if ($stderr) { $lines += ($stderr -split "\r?\n") }
  $lines = @($lines | Where-Object { $null -ne $_ -and $_.Length -gt 0 })

  return [pscustomobject]@{
    TimedOut = $false
    StartFailed = $false
    ExitCode = $proc.ExitCode
    Output = $lines
  }
}
