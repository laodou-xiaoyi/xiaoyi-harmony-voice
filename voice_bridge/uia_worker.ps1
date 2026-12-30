param([uint32]$MaxElements = 8000)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
} catch {}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$src = @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class UiaProbe {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassNameW(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
Add-Type -TypeDefinition $src -Language CSharp

function Get-WindowList {
  $wins = New-Object System.Collections.ArrayList
  $cb = [UiaProbe+EnumProc]{
    param($h, $l)
    if (-not [UiaProbe]::IsWindowVisible($h)) { return $true }
    $sb = New-Object System.Text.StringBuilder 512
    [void][UiaProbe]::GetWindowTextW($h, $sb, 512)
    $title = $sb.ToString()
    $cb2 = New-Object System.Text.StringBuilder 256
    [void][UiaProbe]::GetClassNameW($h, $cb2, 256)
    $cls = $cb2.ToString()
    $pidOut = [uint32]0
    [void][UiaProbe]::GetWindowThreadProcessId($h, [ref]$pidOut)
    $exe = ""
    try { $exe = (Get-Process -Id $pidOut -ErrorAction Stop).ProcessName + ".exe" } catch {}
    if ($title -eq "" -and $exe -eq "") { return $true }
    [void]$wins.Add(@{ hwnd = [long]$h; pid = [int]$pidOut; exe = $exe; title = $title; class = $cls; foreground = ($h -eq [UiaProbe]::GetForegroundWindow()) })
    return $true
  }
  [void][UiaProbe]::EnumWindows($cb, [IntPtr]::Zero)
  return $wins
}

function Get-FocusedElement {
  try {
    $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
    if ($null -eq $fe) { return $null }
    $c = $fe.Current
    $rid = ""; try { $rid = ($fe.GetRuntimeId() -join '.') } catch {}
    $rr = $c.BoundingRectangle
    $fx = Safe-Num ([double]$rr.X); $fy = Safe-Num ([double]$rr.Y); $fw = Safe-Num ([double]$rr.Width); $fh = Safe-Num ([double]$rr.Height)
    $o = @{
      controlType = $c.ControlType.ProgrammaticName
      className = $c.ClassName
      name = $c.Name
      frameworkId = $c.FrameworkId
      processId = [int]$c.ProcessId
      nativeWindowHandle = [long]$c.NativeWindowHandle
      enabled = [bool]$c.IsEnabled
      keyboardFocusable = [bool]$c.IsKeyboardFocusable
      hasKeyboardFocus = [bool]$c.HasKeyboardFocus
      offscreen = [bool]$c.IsOffscreen
      rid = $rid
      x = $fx; y = $fy; w = $fw; h = $fh
      valuePattern = $false; valueReadOnly = $null
      textPattern = $false; textReadOnly = $null
    }
    try { $vp = $fe.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $o.valuePattern = $true; $o.valueReadOnly = [bool]$vp.Current.IsReadOnly } catch {}
    try { $tp = $fe.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern); $o.textPattern = $true; $o.textReadOnly = $tp.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute) } catch {}
    return $o
  } catch { return $null }
}

function Get-Snapshot([long]$Hwnd) {
  if ($Hwnd -le 0) {
    $Hwnd = [long][UiaProbe]::GetForegroundWindow()
    if ($Hwnd -le 0) { return @{ ok = $false; error = "no_foreground" } }
  }
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$Hwnd)
    $windowPid = 0
    try { $windowPid = [int]$root.Current.ProcessId } catch {}
    $docCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Document)
    $doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $docCond)
    $text = ""
    if ($null -ne $doc) { try { $tp = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern); $text = $tp.DocumentRange.GetText(-1) } catch {} }
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
    $els = New-Object System.Collections.ArrayList
    $entries = New-Object System.Collections.ArrayList
    $btnRects = New-Object System.Collections.ArrayList
    $images = New-Object System.Collections.ArrayList
    $edits = New-Object System.Collections.ArrayList
    $count = 0
    $truncated = $false
    foreach ($e in $all) {
      try {
        $c = $e.Current
        $ct = $c.ControlType.ProgrammaticName
        $rr = $c.BoundingRectangle
        $rid = ""; try { $rid = ($e.GetRuntimeId() -join '.') } catch {}
        $prid = ""; $pname = ""
        try { $par = $walker.GetParent($e); if ($null -ne $par) { $prid = ($par.GetRuntimeId() -join '.'); $pname = $par.Current.Name } } catch {}
        $name = [string]$c.Name
        $off = [bool]$c.IsOffscreen
        $x = Safe-Num ([double]$rr.X); $y = Safe-Num ([double]$rr.Y); $w = Safe-Num ([double]$rr.Width); $h = Safe-Num ([double]$rr.Height)
        $ix = $null; $iy = $null; $iw = $null; $ih = $null
        if ($null -ne $x -and $null -ne $y -and $null -ne $w -and $null -ne $h) { $ix = [int]$x; $iy = [int]$y; $iw = [int]$w; $ih = [int]$h }
        if ($count -lt $MaxElements) {
          [void]$els.Add(@{ type = $ct; name = $name; x = $x; y = $y; w = $w; h = $h; off = $off; offscreen = $off; rid = $rid; parentRid = $prid; parentName = $pname })
          $count++
        } else { $truncated = $true }
        if ($name -and $null -ne $ix) {
          if ($ct -eq 'ControlType.Button') { [void]$btnRects.Add(@{ name = $name.Trim(); x = $ix; y = $iy; w = $iw; h = $ih; rid = $rid; off = $off; offscreen = $off }) }
          elseif ($ct -eq 'ControlType.Text' -or $ct -eq 'ControlType.ListItem' -or $ct -eq 'ControlType.DataItem') { [void]$entries.Add(@{ type = $ct; name = $name; x = $ix; y = $iy; w = $iw; h = $ih; offscreen = $off; rid = $rid }) }
          elseif ($ct -eq 'ControlType.Image') { [void]$images.Add(@{ name = $name; x = $ix; y = $iy; w = $iw; h = $ih; offscreen = $off; rid = $rid }) }
        }
        if ($ct -eq 'ControlType.Edit') {
          $ed = @{ name = $name; cls = $c.ClassName; rid = $rid; enabled = [bool]$c.IsEnabled; kbFocusable = [bool]$c.IsKeyboardFocusable; hasFocus = [bool]$c.HasKeyboardFocus; off = $off; valueLen = $null; valueReadOnly = $null; textPattern = $false; textReadOnly = $null }
          try { $vp = $e.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $ed.valueLen = ([string]$vp.Current.Value).Length; $ed.valueReadOnly = [bool]$vp.Current.IsReadOnly } catch {}
          try { $etp = $e.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern); $ed.textPattern = $true; $ed.textReadOnly = $etp.DocumentRange.GetAttributeValue([System.Windows.Automation.TextPattern]::IsReadOnlyAttribute) } catch {}
          [void]$edits.Add($ed)
        }
      } catch {}
    }
    return @{ ok = $true; hwnd = $Hwnd; pid = $windowPid; text = $text; elements = @($els); entries = @($entries); buttonRects = @($btnRects); images = @($images); edits = @($edits); focused = (Get-FocusedElement); count = $count; truncated = $truncated }
  } catch {
    return @{ ok = $false; hwnd = $Hwnd; error = $_.Exception.Message }
  }
}

$tabChar = [string][char]9
$enc = New-Object System.Text.UTF8Encoding($false)
function Safe-Num([double]$v) { if ([double]::IsNaN($v) -or [double]::IsInfinity($v)) { return $null }; return $v }
while ($true) {
  try { $line = [Console]::In.ReadLine() } catch { break }
  if ($null -eq $line) { break }
  if ($line.Length -eq 0) { continue }
  $flds = $line.Split([char]9)
  $id = $flds[0]
  $cmd = if ($flds.Length -ge 2) { $flds[1] } else { "" }
  $arg = if ($flds.Length -ge 3) { $flds[2] } else { "" }
  try {
    $obj = $null
    switch ($cmd) {
      "windows" { $obj = @{ ok = $true; windows = @(Get-WindowList) } }
      "focus" { $obj = @{ ok = $true; focused = (Get-FocusedElement) } }
      "snapshot" {
        $hwnd = [long]0
        try { $hwnd = [long]$arg } catch { $hwnd = 0 }
        $obj = Get-Snapshot $hwnd
      }
      default { $obj = @{ ok = $false; error = "unknown_command" } }
    }
    $json = $obj | ConvertTo-Json -Compress -Depth 6
    $b64 = [Convert]::ToBase64String($enc.GetBytes($json))
    [Console]::Out.WriteLine($id + $tabChar + "OK" + $tabChar + $b64)
  } catch {
    [Console]::Out.WriteLine($id + $tabChar + "ERR" + $tabChar + $_.Exception.Message)
  }
  [Console]::Out.Flush()
}
