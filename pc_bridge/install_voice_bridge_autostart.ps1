param(
  [string]$TaskName = "Elyrium-Xiaoyi-VoiceBridge-AutoStart",
  [int]$DelaySeconds = 15,
  [switch]$RunNow
)

$ErrorActionPreference = "Stop"
if ($DelaySeconds -lt 0) { throw "DelaySeconds must be zero or greater." }

$root = $PSScriptRoot
$launcher = Join-Path $root "control.ps1"
if (-not (Test-Path -LiteralPath $launcher)) { throw "Autostart launcher missing: $launcher" }

$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$argument = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcher`" -Action start -Autostart -Device auto"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument $argument
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
if ($DelaySeconds -gt 0) { $trigger.Delay = "PT${DelaySeconds}S" }
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 3) `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -Hidden

Register-ScheduledTask `
  -TaskName $TaskName `
  -TaskPath "\Elyrium\" `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description "Xiaoyi voice bridge autostart at user logon. Starts standalone 17891 bridge, USB audio bridge when a phone is connected, and the port watchdog." `
  -Force | Out-Null

$task = Get-ScheduledTask -TaskName $TaskName -TaskPath "\Elyrium\"
Write-Output ("Registered task: " + $task.TaskPath + $task.TaskName)
Write-Output ("User: " + $user)
Write-Output ("Logon delay: " + $DelaySeconds + " seconds")
Write-Output ("Launcher: " + $launcher)

if ($RunNow) {
  Start-ScheduledTask -TaskName $TaskName -TaskPath "\Elyrium\"
  Write-Output "Scheduled task started now for verification."
}
